// Los precios de las tiendas online de los súper, consultados en el momento: al abrir la
// ficha de un producto con EAN, se le pregunta a cada cadena (su buscador público de
// VTEX, el mismo que usa su web) y la respuesta se guarda ONLINE_FRESCO_HORAS. La prueba,
// test/online.test.mjs (los tests nunca salen a las tiendas: setOnlineFetch).
//
// Es aparte de los tickets: el precio online es el de la web (puede variar con la
// sucursal o el código postal) y no es de nadie.
//
//   online_productos   uno por cadena + sku, con su precio, visto_at (la última vez que
//                      la tienda lo devolvió) y cambio_at (desde cuándo tiene ese precio)
//   online_historial   un renglón por cada precio distinto (sólo cuando cambia)
//   online_consultas   cuándo se le preguntó a cada cadena por cada EAN (aunque no lo
//                      tuviera: así no se le vuelve a preguntar en cada ficha). Un error
//                      de red no anota nada: se pregunta de nuevo la próxima vez.
import { sql, txBatch } from './db.mjs';
import { eanValido, medidaDe, medidaLabel, precioMedida, tidyNombre, candidatos, normTexto } from './productos.mjs';

// Las cadenas que se consultan. `nombre` es como se guarda y se muestra. Todas VTEX: sumar
// otra es sumar su renglón (y probar cómo vienen el tachado y la medida).
//   lista     de dónde sale el precio tachado. En Jumbo, Disco y Vea (Cencosud, la misma
//             web) el ListPrice no es un precio (una leche de $3.031 trae 250.496): sólo
//             vale PriceWithoutDiscount.
//   gramaje   si el "Gramaje de unidad de consumo" es el contenido (en Carrefour: 200 GRS
//             las Pepitas de 200 g). En ChangoMás es la unidad del precio por medida (1 KG
//             el dulce de leche de 400 g): ahí la medida sale del nombre.
const LISTA_VTEX = ['ListPrice', 'PriceWithoutDiscount'];
const LISTA_CENCOSUD = ['PriceWithoutDiscount'];
export const CADENAS_ONLINE = [
  { nombre: 'Carrefour', base: 'https://www.carrefour.com.ar', lista: LISTA_VTEX, gramaje: true },
  { nombre: 'Jumbo', base: 'https://www.jumbo.com.ar', lista: LISTA_CENCOSUD },
  { nombre: 'Disco', base: 'https://www.disco.com.ar', lista: LISTA_CENCOSUD },
  { nombre: 'Vea', base: 'https://www.vea.com.ar', lista: LISTA_CENCOSUD },
  { nombre: 'ChangoMás', base: 'https://www.masonline.com.ar', lista: LISTA_VTEX },
  { nombre: 'DIA', base: 'https://diaonline.supermercadosdia.com.ar', lista: LISTA_VTEX },
];
// Un tachado de más de LISTA_MAX veces el precio es un dato roto, no una oferta.
export const LISTA_MAX = 5;
export const ONLINE_FRESCO_HORAS = 24;
export const ONLINE_TIMEOUT_MS = 3000;

let _fetch = (...a) => fetch(...a);
// Para los tests: unas tiendas falsas.
export function setOnlineFetch(fn) { _fetch = fn; }

const round2 = (n) => Math.round(n * 100) / 100;
const norm = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
const primero = (v) => (Array.isArray(v) ? v[0] : v);
const texto = (s, max) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

// Cómo escriben las unidades las tiendas → la unidad de medidaDe.
const UNIDADES_VTEX = { grm: 'g', grs: 'g', gr: 'g', g: 'g', kgm: 'kg', kgs: 'kg', kg: 'kg', cm3: 'ml', ml: 'ml', mlt: 'ml', cc: 'ml',
  ltr: 'l', lts: 'l', lt: 'l', l: 'l', uni: 'u', un: 'u', u: 'u' };

// La medida de un texto: "1 Lts", "300 Grs", "Leche Bot 1l", "Yerba 1,5 Kg". La última
// que aparezca (en "Serenisima 3 - 1 Lt", el 1 Lt). null si no dice.
const MEDIDA_RE = /(\d+(?:[.,]\d+)?)\s*(kgm|kgs|kg|grm|grs|gr|g|cm3|mlt|ml|cc|ltr|lts|lt|l|uni|un|u)(?![a-z])/gi;
export function medidaDeTexto(s) {
  const ms = [...norm(s).matchAll(MEDIDA_RE)];
  const m = ms[ms.length - 1];
  return m ? medidaDe(m[1].replace(',', '.'), UNIDADES_VTEX[m[2]]) : null;
}

// La medida de un producto: el "Gramaje" (Carrefour), el "Contenido Neto" (Cencosud) o el nombre.
function medidaVtex(p, nombre, cadena) {
  const uni = UNIDADES_VTEX[norm(primero(p['Gramaje de unidad de medida']))];
  return (cadena.gramaje ? medidaDe(primero(p['Gramaje de unidad de consumo']), uni) : null)
    || medidaDeTexto(primero(p['Contenido Neto']))
    || medidaDeTexto(nombre);
}

// Las promos que valen para todos (las de una tarjeta o un banco traen RestrictionsBins).
function promosDe(offer) {
  const ts = offer?.PromotionTeasers || [];
  const generales = ts.filter((t) => !(t?.Conditions?.Parameters || []).some((p) => p?.Name === 'RestrictionsBins'));
  return texto([...new Set(generales.map((t) => String(t?.Name || '').trim()).filter(Boolean))].join(' · '), 200);
}

// Un producto de VTEX → un renglón por cada item (sku) con precio. El precio es el de la
// web con sus promos para todos; precio_lista, el tachado (si es más, de los campos de
// `cadena.lista`).
export function normalizarVtex(p, cadena = CADENAS_ONLINE[0]) {
  const out = [];
  const marca = norm(p.brand) === 'generico' ? '' : tidyNombre(texto(p.brand, 60));
  const categoria = texto(String(primero(p.categories) || '').split('/').filter(Boolean)[0], 60);
  const url = /^https:\/\/[^\s"<>]+$/.test(String(p.link || '')) ? String(p.link).slice(0, 300) : '';
  for (const it of p.items || []) {
    const seller = (it.sellers || []).find((s) => s.sellerDefault) || it.sellers?.[0];
    const o = seller?.commertialOffer;
    const precio = Number(o?.Price);
    if (!(precio > 0) || !it.itemId) continue;
    const unidad = it.measurementUnit === 'kg' ? 'kg' : 'u';
    const nombre = tidyNombre(texto(it.nameComplete || it.name || p.productName, 160));
    const m = unidad === 'kg' ? null : medidaVtex(p, nombre, cadena);
    const lista = Math.max(0, ...(cadena.lista || LISTA_VTEX).map((k) => Number(o[k]) || 0));
    out.push({
      sku: texto(it.itemId, 40),
      ean: eanValido(it.ean),
      nombre,
      marca,
      medida: m?.medida ?? null,
      medida_unidad: m?.unidad ?? '',
      unidad,
      categoria,
      url,
      precio: round2(precio),
      precio_lista: lista > precio && lista <= precio * LISTA_MAX ? round2(lista) : null,
      precio_medida: precioMedida({ precio_unit: precio, unidad, medida: m?.medida, medida_unidad: m?.unidad }),
      promos: promosDe(o),
      disponible: o.AvailableQuantity > 0 || o.IsAvailable === true ? 1 : 0,
      // La foto: la del producto en la app y para elegir entre los parecidos.
      imagen: /^https:\/\/[^\s"<>]+$/.test(String(it.images?.[0]?.imageUrl || '')) ? String(it.images[0].imageUrl).slice(0, 300) : '',
    });
  }
  return out;
}

// Lo que tiene una cadena con esos EAN (uno o varios en un mismo pedido). Tira si la
// tienda no contesta.
export async function buscarEnVtex(cadena, eans) {
  // Sin _from/_to, VTEX devuelve hasta 10: con varios EAN se le piden todos (hasta 50).
  const fq = eans.map((e) => `fq=alternateIds_Ean:${encodeURIComponent(e)}`).join('&');
  const data = await vtex(cadena, eans.length > 1 ? `${fq}&_from=0&_to=${Math.min(49, eans.length * 2 - 1)}` : fq);
  return data.flatMap((p) => normalizarVtex(p, cadena)).filter((it) => eans.includes(it.ean));
}

// Un pedido al buscador de una cadena. Tira si la tienda no contesta.
async function vtex(cadena, query) {
  const res = await _fetch(`${cadena.base}/api/catalog_system/pub/products/search?${query}`, {
    signal: AbortSignal.timeout(ONLINE_TIMEOUT_MS),
    headers: { accept: 'application/json', 'user-agent': 'Mozilla/5.0 (compatible; comparame-esta)' },
  });
  if (!res.ok && res.status !== 206) throw new Error(`${cadena.nombre} ${res.status}`);
  const data = await res.json();
  if (!Array.isArray(data)) throw new Error(`${cadena.nombre}: respuesta rara`);
  return data;
}

// ---------- Un producto sin EAN: "¿Es alguno de estos?" ----------
// Se lo busca por texto (marca + nombre + medida) en todas las cadenas y se ofrecen los
// PARECIDOS_MAX más parecidos con EAN: misma marca y misma medida si las dos la dicen, y
// palabras en común (candidatos de lib/productos.mjs, como "¿Ya existe?" en la revisión).
// Nunca se elige solo: quien lo confirma le pone ese EAN al producto (PATCH /api/productos/:id)
// y desde ahí se compara por el código en todas.
export const PARECIDOS_MAX = 3;
export const PARECIDOS_POR_CADENA = 10;
export const PARECIDOS_MIN = 0.25;
export const PARECIDOS_DIAS = 7;
// Lo guardado en online_parecidos, si todavía vale para ese producto (misma búsqueda, de
// hace menos de PARECIDOS_DIAS); si no, null (hay que buscar).
export function parecidosGuardados(row, p, ahora = new Date()) {
  if (!row || row.q !== textoBusqueda(p) || row.buscado_at < new Date(ahora.getTime() - PARECIDOS_DIAS * 864e5).toISOString()) return null;
  try { const xs = JSON.parse(row.parecidos); return Array.isArray(xs) ? xs : null; } catch { return null; }
}
// Busca los parecidos (parecidosOnline) y los guarda.
// Si ninguna cadena contestó, no se guarda nada (que se intente de nuevo la próxima).
export async function buscarParecidos(p, ahora = new Date()) {
  const { parecidos: xs, contestaron } = await parecidosOnline(p);
  if (!contestaron) return xs;
  await sql(`insert into online_parecidos (producto_id, q, buscado_at, parecidos) values (?1, ?2, ?3, ?4)
             on conflict (producto_id) do update set q = excluded.q, buscado_at = excluded.buscado_at, parecidos = excluded.parecidos`,
  [p.id, textoBusqueda(p), ahora.toISOString(), JSON.stringify(xs)]);
  return xs;
}
export const textoBusqueda = (p) => texto(`${p.marca || ''} ${p.nombre || ''} ${medidaLabel(p.medida, p.medida_unidad)}`, 120);

// Primero con la medida ("Playadito Yerba suave 1 kg") y, si no aparece nada parecido, sin
// ella (ni para buscar ni para filtrar: la del ticket puede estar mal; igual se confirma).
// Devuelve { parecidos, contestaron } (cuántas cadenas contestaron).
export async function parecidosOnline(p) {
  const sinMedida = { ...p, medida: null, medida_unidad: '' };
  const pasadas = [[textoBusqueda(p), p]];
  if (p.medida) pasadas.push([textoBusqueda(sinMedida), sinMedida]);
  let contestaron = 0;
  for (const [q, prod] of pasadas.filter(([q]) => q)) {
    const query = `ft=${encodeURIComponent(q)}&_from=0&_to=${PARECIDOS_POR_CADENA - 1}`;
    const res = await Promise.all(CADENAS_ONLINE.map((c) => vtex(c, query).then(
      (data) => data.flatMap((x) => normalizarVtex(x, c)).map((it) => ({ ...it, cadena: c.nombre })),
      (e) => { console.error('[online] parecidos', c.nombre, e?.message || e); return null; },
    )));
    contestaron = Math.max(contestaron, res.filter(Boolean).length);
    const parecidos = elegirParecidos(prod, res.filter(Boolean).flat());
    if (parecidos.length) return { parecidos, contestaron };
  }
  return { parecidos: [], contestaron };
}

// La marca de la web cuenta como la misma si una contiene a la otra ("Serenísima" del
// ticket y "La Serenísima" de la web).
const mismaMarca = (a, b) => { const x = normTexto(a), y = normTexto(b); return !!x && !!y && (x.includes(y) || y.includes(x)); };
function elegirParecidos(p, items) {
  // Uno por EAN (el mismo producto en varias cadenas), con las cadenas donde hay stock. El
  // precio no va: el de lo que no tiene stock es el de cuando se vendía.
  const porEan = new Map();
  for (const it of items) {
    if (!it.ean || it.unidad === 'kg') continue;
    const ya = porEan.get(it.ean) || porEan.set(it.ean, { ...it, cadenas: [] }).get(it.ean);
    if (it.disponible && !ya.cadenas.includes(it.cadena)) ya.cadenas.push(it.cadena);
    if (!ya.imagen) ya.imagen = it.imagen;
  }
  const orden = new Map(CADENAS_ONLINE.map((c, i) => [c.nombre, i]));
  const xs = [...porEan.values()].map((x) => (p.marca && mismaMarca(p.marca, x.marca) ? { ...x, marca: p.marca } : x));
  return candidatos(p, xs, { max: PARECIDOS_MAX, min: PARECIDOS_MIN }).map(({ producto: x, score }) => ({
    ean: x.ean, nombre: x.nombre, marca: x.marca, medida: x.medida, medida_unidad: x.medida_unidad,
    imagen: x.imagen, cadenas: x.cadenas.sort((a, b) => orden.get(a) - orden.get(b)), score,
  }));
}

const COLS = ['sku', 'ean', 'nombre', 'marca', 'medida', 'medida_unidad', 'unidad', 'categoria', 'url',
  'precio', 'precio_lista', 'precio_medida', 'promos', 'disponible', 'imagen'];
// Los items como tabla: (select json_extract(value, '$.sku') as sku, …) j
const TABLA = `(select ${COLS.map((c) => `json_extract(value, '$.${c}') as ${c}`).join(', ')} from json_each(?2)) j`;
const CAMBIO = 'p.precio <> j.precio or ifnull(p.precio_lista, -1) <> ifnull(j.precio_lista, -1)';

// Guardar lo que devolvió una cadena: el historial de los que son nuevos o cambiaron de
// precio y el upsert (en este orden: el historial mira el precio de antes).
export function guardarOnlineStmts(cadena, items, ahora) {
  const params = [cadena, JSON.stringify(items), ahora];
  return [
    [`insert into online_historial (cadena, sku, precio, precio_lista, desde)
      select ?1, j.sku, j.precio, j.precio_lista, ?3
        from ${TABLA} left join online_productos p on p.cadena = ?1 and p.sku = j.sku
       where p.sku is null or ${CAMBIO}
      on conflict (cadena, sku, desde) do update set precio = excluded.precio, precio_lista = excluded.precio_lista`, params],
    [`insert into online_productos (cadena, ${COLS.join(', ')}, visto_at, cambio_at)
      select ?1, ${COLS.map((c) => `j.${c}`).join(', ')}, ?3, ?3 from ${TABLA} where true
      on conflict (cadena, sku) do update set
        ${COLS.filter((c) => c !== 'sku').map((c) => `${c} = excluded.${c}`).join(', ')},
        cambio_at = case when online_productos.precio <> excluded.precio
                           or ifnull(online_productos.precio_lista, -1) <> ifnull(excluded.precio_lista, -1)
                         then excluded.cambio_at else online_productos.cambio_at end,
        visto_at = excluded.visto_at`, params],
  ];
}

// La foto de un producto: la de las webs con su EAN (primero de una con stock). Va en los
// select de productos: `select …, ${FOTO_SQL} from productos`.
export const FOTO_SQL = `(select o.imagen from online_productos o where productos.ean <> '' and o.ean = productos.ean and o.imagen <> ''
  order by o.disponible desc limit 1) as foto`;

// Las cadenas a las que no se les preguntó por un EAN en las últimas ONLINE_FRESCO_HORAS,
// según sus filas de online_consultas (CONSULTAS_SQL).
export const CONSULTAS_SQL = 'select cadena, consultado_at from online_consultas where ean = ?1';
const desdeFresco = (ahora) => new Date(ahora.getTime() - ONLINE_FRESCO_HORAS * 3600_000).toISOString();
export function cadenasPorConsultar(consultas, ahora = new Date()) {
  const desde = desdeFresco(ahora);
  const frescas = new Set(consultas.filter((r) => r.consultado_at > desde).map((r) => r.cadena));
  return CADENAS_ONLINE.filter((c) => !frescas.has(c.nombre));
}

// Cuántos EAN por vez (van todos en un mismo pedido a cada cadena: VTEX acepta 40 sin problema).
export const ONLINE_POR_VEZ = 30;

// Pregunta por esos EAN (uno o varios) a las cadenas que no se consultaron hace poco y lo
// guarda: un pedido por cadena con los que le faltan, todas a la vez. La que no contesta
// queda para la próxima. Los EAN ya consultados en todas se saltean; de los otros, hasta
// ONLINE_POR_VEZ. Devuelve cuántos EAN se consultaron.
export async function actualizarOnline(eans, { ahora = new Date() } = {}) {
  const lista = [...new Set((Array.isArray(eans) ? eans : [eans]).map((e) => eanValido(e)).filter(Boolean))];
  if (!lista.length) return 0;
  const desde = desdeFresco(ahora);
  const frescas = await sql(`select ean, cadena from online_consultas
                              where ean in (select value from json_each(?1)) and consultado_at > ?2`, [JSON.stringify(lista), desde]);
  const fresca = new Set(frescas.map((r) => `${r.cadena}|${r.ean}`));
  const faltan = (c, e) => !fresca.has(`${c.nombre}|${e}`);
  const toca = lista.filter((e) => CADENAS_ONLINE.some((c) => faltan(c, e))).slice(0, ONLINE_POR_VEZ);
  if (!toca.length) return 0;
  const res = await Promise.all(CADENAS_ONLINE.map((c) => {
    const es = toca.filter((e) => faltan(c, e));
    if (!es.length) return null;
    return buscarEnVtex(c, es).then((items) => ({ c, es, items }), (e) => {
      console.error('[online]', c.nombre, es.join(','), e?.message || e);
      return null;
    });
  }));
  const iso = ahora.toISOString();
  const stmts = [];
  for (const { c, es, items } of res.filter(Boolean)) {
    if (items.length) stmts.push(...guardarOnlineStmts(c.nombre, items, iso));
    for (const e of es) {
      stmts.push([`insert into online_consultas (cadena, ean, consultado_at, encontrados) values (?1, ?2, ?3, ?4)
                   on conflict (cadena, ean) do update set consultado_at = excluded.consultado_at, encontrados = excluded.encontrados`,
      [c.nombre, e, iso, items.filter((it) => it.ean === e).length]]);
    }
  }
  if (stmts.length) await txBatch(stmts);
  return toca.length;
}

// ---------- Lo que hace el servidor solo (la tarea programada del Worker) ----------
// Cada ONLINE_CRON (wrangler.toml [triggers]) busca en las webs los productos con código de
// todo el catálogo: primero los que no tienen foto, después los de precio más viejo, hasta
// ONLINE_CRON_MAX por vez (en un solo pedido por cadena). Así la foto y el precio están
// aunque nadie abra la app, y la ficha casi nunca tiene que esperar. Poco por vez y cada
// hora: leer las respuestas de VTEX (JSON grandes) es lo que gasta CPU, y el plan gratis
// da 10 ms por corrida (con 30 a 90 códigos por vez llegaba a 120 ms).
export const ONLINE_CRON_MAX = 10;
// Corre en cada tarea programada aunque no haya nada que hacer: sus subconsultas van por
// online_consultas_ean_idx y online_productos_ean_disp_idx (test/indices.test.mjs).
export const CRON_EANS_SQL = `select p.ean from productos p
       where p.ean <> '' and (select count(*) from online_consultas c where c.ean = p.ean and c.consultado_at > ?1) < ?2
       group by p.ean
       order by exists (select 1 from online_productos o where o.ean = p.ean and o.imagen <> ''),
                (select min(c.consultado_at) from online_consultas c where c.ean = p.ean) nulls first
       limit ?3`;
export async function completarOnline({ ahora = new Date(), max = ONLINE_CRON_MAX } = {}) {
  const eans = (await sql(CRON_EANS_SQL, [desdeFresco(ahora), CADENAS_ONLINE.length, max])).map((r) => r.ean).filter((e) => eanValido(e));
  let n = 0;
  for (let i = 0; i < eans.length; i += ONLINE_POR_VEZ) n += await actualizarOnline(eans.slice(i, i + ONLINE_POR_VEZ), { ahora });
  return n;
}

// ---------- Buscar en las webs desde el buscador de Productos ----------
// "yerba playadito" → los productos de las seis webs, uno por EAN (aunque esté en varias),
// con lo de cada cadena (`ofertas`) y `desde`: el más barato con stock. Primero los que
// tienen todas las palabras buscadas, después los que están en más cadenas. Lo que traen
// se guarda como cualquier precio online (online_productos: así su ficha y su foto ya
// están), y la búsqueda entera BUSQUEDA_HORAS, para no salir a las webs con cada "yerba".
// No suma nada al catálogo: los productos entran por los tickets.
export const BUSQUEDA_HORAS = 6;
export const BUSQUEDA_MAX = 20;
export const BUSQUEDA_POR_CADENA = 12;
export const BUSQUEDA_MIN_LETRAS = 3;
const OFERTA_COLS = ['cadena', 'url', 'unidad', 'precio', 'precio_lista', 'precio_medida', 'promos', 'disponible'];

export function agruparBusqueda(q, porCadena) {
  const palabras = normTexto(q).split(' ').filter((w) => w.length > 1);
  const porEan = new Map();
  for (const { c, items } of porCadena) {
    for (const it of items) {
      if (!it.ean || it.unidad === 'kg') continue;
      let g = porEan.get(it.ean);
      if (!g) {
        g = { ean: it.ean, nombre: it.nombre, marca: it.marca, medida: it.medida, medida_unidad: it.medida_unidad, imagen: it.imagen, ofertas: [] };
        porEan.set(it.ean, g);
      }
      if (!g.imagen) g.imagen = it.imagen;
      if (g.ofertas.some((o) => o.cadena === c.nombre)) continue;
      g.ofertas.push(Object.fromEntries(OFERTA_COLS.map((k) => [k, k === 'cadena' ? c.nombre : it[k]])));
    }
  }
  const orden = new Map(CADENAS_ONLINE.map((c, i) => [c.nombre, i]));
  const tiene = (g) => { const t = normTexto(`${g.marca} ${g.nombre}`); return palabras.filter((w) => t.includes(w)).length; };
  return [...porEan.values()].map((g) => {
    g.ofertas.sort((a, b) => b.disponible - a.disponible || a.precio - b.precio || orden.get(a.cadena) - orden.get(b.cadena));
    const conStock = g.ofertas.filter((o) => o.disponible);
    return { ...g, desde: conStock[0]?.precio ?? null, cadenas: conStock.length, _tiene: tiene(g) };
  }).sort((a, b) => b._tiene - a._tiene || b.cadenas - a.cadenas || (a.desde ?? Infinity) - (b.desde ?? Infinity))
    .slice(0, BUSQUEDA_MAX).map(({ _tiene, ...g }) => g);
}

export async function buscarEnWebs(q, ahora = new Date()) {
  const qKey = normTexto(q).slice(0, 80);
  if (qKey.replace(/ /g, '').length < BUSQUEDA_MIN_LETRAS) return [];
  const desde = new Date(ahora.getTime() - BUSQUEDA_HORAS * 3600_000).toISOString();
  const [guardada] = await sql('select resultados from online_busquedas where q_key = ?1 and buscado_at > ?2', [qKey, desde]);
  if (guardada) { try { return JSON.parse(guardada.resultados); } catch { /* se busca de nuevo */ } }
  const query = `ft=${encodeURIComponent(qKey)}&_from=0&_to=${BUSQUEDA_POR_CADENA - 1}`;
  const porCadena = (await Promise.all(CADENAS_ONLINE.map((c) => vtex(c, query).then(
    (data) => ({ c, items: data.flatMap((x) => normalizarVtex(x, c)) }),
    (e) => { console.error('[online] buscar', c.nombre, e?.message || e); return null; },
  )))).filter(Boolean);
  const resultados = agruparBusqueda(q, porCadena);
  const iso = ahora.toISOString();
  const stmts = porCadena.filter((x) => x.items.some((it) => it.ean)).flatMap(({ c, items }) => guardarOnlineStmts(c.nombre, items.filter((it) => it.ean), iso));
  // Si ninguna cadena contestó, no se guarda la búsqueda (se reintenta la próxima).
  if (porCadena.length) {
    stmts.push([`insert into online_busquedas (q_key, buscado_at, resultados) values (?1, ?2, ?3)
                 on conflict (q_key) do update set buscado_at = excluded.buscado_at, resultados = excluded.resultados`, [qKey, iso, JSON.stringify(resultados)]]);
  }
  if (stmts.length) await txBatch(stmts);
  return resultados;
}

// La ficha de un producto de la web (no está en el catálogo): lo de cada cadena por su EAN.
export const ONLINE_EAN_SQL = `select cadena, sku, nombre, url, unidad, medida, medida_unidad, precio, precio_lista, precio_medida, promos, disponible, imagen, visto_at, cambio_at
    from online_productos where ean = ?1
   order by disponible desc, coalesce(precio_medida, precio), cadena`;
