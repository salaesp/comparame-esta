# comparame-esta

Comparar precios entre lugares a partir de las fotos de los tickets, compartiendo los precios
con amigos. Diseño y decisiones en `docs/diseno.md`; cómo ponerla en marcha en `docs/setup.md`.
Toda la UI y los textos van en castellano rioplatense.

## Qué hace

- **Login con Google** (cliente OAuth propio de esta app), con un **cupo** de `MAX_USERS` (50)
  personas, como Gastienzos (`lib/cupo.mjs`: `allowed_emails` pasan siempre, el resto a
  `lista_espera`).
- **Cargar un ticket**: el "+" (cámara) abre "Nuevo ticket" sin disparar nada solo (`abrirCarga`); un
  solo botón, "Agregar foto o PDF" (`fotosAddHtml`, el input `foto-in` sin `capture`: el teléfono
  ofrece cámara, galería o archivos). También llegan arrastrándolas (en la compu) o por
  **Compartir** desde otra app (`share_target` del manifest → `POST /api/compartir`, que atiende el
  SW: guarda los archivos en la caché `comparame-compartido` y abre `/?compartido=1`,
  `recibirCompartido`; sin SW, `api/compartir.mjs` vuelve con `?compartido=0`). Hasta `FOTOS_MAX`
  (6) fotos, que se achican en el teléfono (1600 px, JPEG 0,8) —o un **PDF** (la factura por mail),
  que va tal cual como `document` (`PDF_RE`, `PDF_MAX_BYTES`)— y van
  **todas juntas en un solo pedido** a `POST /api/tickets/leer`, que las manda a **Claude**
  (`lib/lector.mjs`, SDK `@anthropic-ai/sdk`, structured outputs con `RESPUESTA_SCHEMA`). La consigna
  dice que son partes seguidas de un mismo ticket y que el principio de una foto puede repetir el
  final de la anterior: cada producto va una vez y lo repetido va en `descartados` (motivo
  `repetido`), igual que el bloque de descuentos del pie (`informativo`) y lo que no es un producto.
  Los descuentos de un producto van en su `descuento`; `importe` es lo impreso.
- **La revisión** (nada se guarda antes): el lugar, la fecha, el **control contra el total**
  (`controlTotal` en `lib/ticket.mjs`, la misma cuenta en `controlRev` del cliente: contra el total;
  sin total, contra subtotal − ahorro; con sólo subtotal, lo impreso) y cada renglón con su producto:
  **reconocido** (por el alias de la cadena o el EAN), **sugerido** ("¿Ya existe?", `candidatos` de
  `lib/productos.mjs`: palabras en común, misma marca y misma medida) o **nuevo**. Nunca se junta
  solo un producto de otro lugar: se elige en la hoja del renglón. Los repetidos se pueden "Volver a
  poner". `POST /api/tickets` guarda (`guardarStmts` en `lib/catalogo.mjs`, un batch).
- **Comparar**: Productos (buscador + lista con "Más barato en X" sólo si hay más de un lugar), la
  ficha de un producto ("¿Dónde está más barato?": el último precio de cada lugar, del más barato al
  más caro; los de más de `FRESCO_DIAS` (30) días, grises; tocar uno con punto abre el Mapa centrado en él con ese producto, `verEnMapa(id, pid)`, y lleva el pin; sin punto no hace nada; "Todos los precios" abre el ticket), Lugares, Mapa y la ficha de un ticket. Se
  compara (ordena) por **kg, litro o unidad de la medida** (`precio_medida`, `comparable`) cuando se sabe; si no, por unidad. Lo que se muestra es lo que costó uno (`precioDe`: el maple, la botella) y abajo el precio por medida (`porQue`).
- **Los lugares** (`lib/catalogo.mjs` `buscarLugar`/`completarLugarStmts`): Claude copia la ciudad y
  el punto de venta (la parte de adelante del número de factura); un ticket se reconoce por la
  dirección y, sin ella, por el punto de venta (una sucursal puede tener varios, uno por caja: se
  suman todos), y cada ticket le completa al lugar lo que no tenga. Como las claves llevan el CUIT
  adelante si se leyó, también se busca por cadena + dirección (`mismaDireccion`): con y sin CUIT es el
  mismo local (con dos CUIT distintos, no). Sin dirección, la revisión avisa
  (`sinDireccionHtml`). La ficha del lugar la corrige (`PATCH /api/lugares/:id`, quien lo creó o
  cargó ahí): con una dirección que ya es de otro, contesta 409 con `otro` (también por `mismaDireccion`) y con `juntar` pasa sus
  tickets, precios y claves a ése. A mano, "Es el mismo que otro" (`openLugarJuntar`, `lugarJuntarHtml`,
  `POST /api/lugares/:id/juntar {con}`) junta dos lugares cualesquiera. Con lugares de más de una ciudad, Productos y Lugares se filtran
  por una (`ciudadesHtml`, `localStorage['cmp:ciudad']`; la ficha del producto pone las otras al
  pie). La ciudad se escribe de una forma (`ciudadLimpia`: "Capital Federal" es CABA).
- **El punto en el mapa** (`lib/geo.mjs`): la dirección y la ciudad pasan por **Georef**
  (apis.datos.gob.ar/georef, la API de direcciones del gobierno: gratis, sin key, sólo Argentina)
  y se guardan `lat`/`lon` en el lugar. Mejor ningún punto que uno mal: sólo si Georef da una
  dirección (o varias a menos de `GEO_CERCA_M`, 300 m); con la ciudad pregunta en esa localidad y,
  si no está, en todo el país quedándose con las de esa ciudad. Se busca una vez por dirección
  (`geo_at`; lat null = no se encontró), vuelve a buscarse si cambian la dirección o la ciudad, y
  si Georef no contesta queda para el próximo `/api/boot` (`ubicarLugares`, en segundo plano con
  `ctx.waitUntil`; al guardar un ticket también, y al corregir el lugar antes de contestar). Tests
  en `test/geo.test.mjs` (los tests nunca salen a Georef: `setGeoFetch`).
- **Buscar el local** (como en Google Maps): en la hoja del lugar de la revisión (`editLugar`) y al
  corregirlo desde su ficha (`openLugarEdit`) la dirección no se escribe: se busca el local
  (`localBuscadorHtml` + `wireLocalBuscador`, arranca con "cadena + dirección o ciudad"): **sólo
  el buscador y el mapa**, sin lista. Los resultados son puntos (`localPinHtml`); tocar uno completa
  la dirección, la ciudad y su `lat`/`lon`, y debajo del mapa queda cuál es (`localSelHtml`). Con un
  solo resultado se elige solo. Si no aparece, "¿No aparece? Escribí la dirección" abre los campos
  (también si el mapa no carga). `GET /api/lugares/buscar?q=&lat=&lon=`
  (`buscarLocales` de `lib/geo.mjs`) le pregunta a **Photon** (photon.komoot.io, OpenStreetMap,
  gratis y sin key), acotado a Argentina y sesgado hacia donde estás o hacia tus lugares de esa
  ciudad (`sesgoBusqueda`). El punto elegido viaja con el lugar (`POST /api/tickets`,
  `PATCH /api/lugares/:id`; `puntoValido`) y se guarda tal cual, sin Georef. Cambiar a mano la
  calle o la ciudad le saca el punto (lo busca Georef); la altura, no. Tests en `test/geo.test.mjs`.
- **Cambiar el lugar de un ticket**: la ficha de un ticket muestra su lugar y, si es tuyo, tocarlo
  abre "¿Dónde fue?" (`openTicketLugar`, el mismo formulario: `lugarFormHtml`/`wireLugarForm`).
  `PATCH /api/tickets/:id {lugar}` (`moverTicketStmts` de `lib/catalogo.mjs`, pide la dirección):
  si con esa dirección ya hay un lugar, el ticket y sus precios pasan a ése; si no y era el único
  ticket del lugar, corrige el lugar ahí mismo; si no, crea uno nuevo. Los otros tickets del lugar
  viejo no cambian (para eso, "Corregir el lugar" en su ficha). Test en `test/lugares.test.mjs`.
- **La pantalla Mapa** (`mapaHtml`, cuarta de la barra): los lugares con punto en un mapa de
  **OpenStreetMap con Leaflet** 1.9.4 (de cdnjs, con integrity, cargado recién al abrirla:
  `cargarLeaflet`; en oscuro los mosaicos van invertidos con un filtro). Cada punto
  (`mapPinHtml`) es la inicial del lugar o, buscando productos, su precio; el más barato
  (`mapaMejor`, entre TODOS sus lugares, como en Productos) tonal con aro. Se pueden elegir
  **varios productos** (`mapa.prods`, `mapaProdsHtml`; «Todos los de «agua»» en el buscador):
  cada lugar muestra el más barato de ellos (`mapaPorLugar`, por la forma de comparar más común). Tocar un punto abre la
  ficha del lugar. Debajo, la misma lista (`mapaRowHtml`) y, con un producto, "No están en el
  mapa" con sus lugares sin punto. **Cerca mío** pide el GPS (`ubicarme`; si el permiso ya está
  dado, centra solo) y ordena por distancia. "Ver en el mapa" de la ficha de un lugar abre esta
  pantalla centrada en él (`verEnMapa`). El buscador de arriba (`mapaSugHtml`) busca productos
  (los que tienen algún lugar en el mapa), **tus lugares** (`elegirLugarMapa`: centra el mapa en él)
  y **otros locales** de OpenStreetMap (`buscarLocalesMapa`, el mismo `/api/lugares/buscar`,
  sesgado hacia donde estás o lo que se está mirando; `elegirLocalMapa` pone su punto y arriba cuál
  es). Un local a menos de `MISMO_LOCAL_M` (80 m) de uno de tus lugares va como ése (`lugarCerca`).
- **Mandar a Gastienzos**: en la ficha de un ticket propio (`gzBotonHtml`) y como acción del toast al
  guardarlo, un link a `https://gastienzos.com.ar/app?add=1&monto=&titulo=&fecha=` (`gastienzosUrl`:
  lo pagado, la cadena, la fecha) que abre el alta de Gastienzos completada (allá lo lee
  `parseLaunchPrefill`); se elige cómo se pagó y se guarda allá. Las cuentas no se conectan. El
  teléfono recuerda cuáles mandaste (`localStorage['cmp:gastienzos']`). Tests en `test/gastienzos.test.mjs`.
- **Los precios online** (`lib/online.mjs`): la ficha de un producto con EAN (`GET /api/productos/:id`) trae lo
  guardado y `online_buscando` (las cadenas por consultar); mientras la app muestra "Buscando en…"
  (`onlineBuscandoHtml`), `GET /api/productos/:id/online` les pregunta en el momento, a la vez, a cada cadena de
  `CADENAS_ONLINE` (Carrefour, Jumbo, Disco, Vea, ChangoMás y DIA) por su buscador público de
  **VTEX** (`/api/catalog_system/pub/products/search?fq=alternateIds_Ean:…`, el mismo que usa su web; sin key) y
  lo guarda: no vuelve a preguntar por ese EAN hasta `ONLINE_FRESCO_HORAS` (24) después (`online_consultas`,
  también si no lo tenía). Si la tienda no contesta (`ONLINE_TIMEOUT_MS`), no se anota y se pregunta la próxima.
  `normalizarVtex`: el precio de la web con sus promos para todos, el tachado (de dónde sale lo dice `lista` de cada
  cadena: en Jumbo, Disco y Vea —Cencosud— el ListPrice viene roto; y nunca más de `LISTA_MAX` veces el precio), la
  medida (el "Gramaje" de Carrefour —en ChangoMás es la unidad del precio por medida: `gramaje`—, el "Contenido
  Neto" de Cencosud o, si no, el nombre: `medidaDeTexto`) y las
  promos sin las de tarjeta o banco. La ficha los muestra aparte ("En las webs de los súper", `onlineRowHtml`,
  con cuándo los mostró la web), sin mezclarlos con los de los tickets, del más barato al más caro. Sumar otra cadena VTEX es sumar su renglón
  (y probar cómo vienen el tachado y la medida). Lo sin stock va al final: VTEX lo devuelve con el precio de
  cuando se vendía. **Sin EAN** (y si no va por peso), la ficha busca sola los parecidos (`parecidosHtml`):
  trae los guardados (`online_parecidos`, `PARECIDOS_DIAS` (7), y de nuevo si cambia la búsqueda) o `parecidos_buscar`,
  y entonces `GET /api/productos/:id/parecidos` (`parecidosOnline`, `buscarParecidos`) lo busca por texto (`ft=`, marca + nombre + medida y,
  si no aparece nada, sin la medida ni para buscar ni para filtrar) en todas las cadenas y devuelve hasta
  `PARECIDOS_MAX` (3) con EAN, filtrados y ordenados con `candidatos` (misma marca —o una contiene a la otra:
  `mismaMarca`— y medida, palabras en común), con su foto y dónde hay stock (sin precio). Si ninguna cadena
  contesta no se guarda (se intenta de nuevo). Nunca se elige solo: tocar uno pide confirmación (`askConfirm`) y le
  pone ese EAN al producto (`PATCH /api/productos/:id`); desde ahí se compara por el código. Sin nada parecido
  dice "No lo encontré en las webs" con "Buscar de nuevo" (`?de_nuevo=1`, sin lo guardado). **La foto** de un
  producto es la de las webs con su EAN (`online_productos.imagen`, `FOTO_SQL` en `/api/boot` y en la ficha; primero
  la de una con stock): en la lista (`prodIcHtml`) y en la ficha, al lado del precio. Para que la tengan sin abrir
  la ficha, una **tarea programada** del Worker (`scheduled` en `worker/index.js`, cada hora: `[triggers]` de
  `wrangler.toml`) corre `completarOnline`: los productos con código de todo el catálogo, primero los sin foto y
  después los de consulta más vieja, hasta `ONLINE_CRON_MAX` (10) por vez en un solo pedido por cadena
  (`actualizarOnline`; poco por vez porque leer las respuestas de VTEX es lo que gasta CPU, y el plan gratis da
  10 ms por corrida). `/api/boot` también busca en segundo plano los suyos sin foto. El
  código de uno que no lo tiene se lo pone también quien lo ve (un amigo): sólo eso, y sin pisar uno que ya está.
  Tests en `test/online.test.mjs` (nunca salen a las tiendas: `setOnlineFetch`).
- **Buscar en las webs** desde el buscador de Productos: debajo de tus productos, cuando dejás de escribir
  (`WEB_ESPERA_MS`, 3 letras o más), `GET /api/productos/web?q=` (`buscarEnWebs`) busca por texto en las seis cadenas
  y devuelve uno por EAN (`agruparBusqueda`: sus `ofertas` por cadena, `desde` el más barato con stock; primero los
  que tienen todas las palabras, después los que están en más cadenas), hasta `BUSQUEDA_MAX` (20). Se guarda
  `BUSQUEDA_HORAS` (6) en `online_busquedas`, y lo que trae queda en `online_productos`. `webBusquedaHtml` /
  `webRowHtml`; tocar uno abre tu ficha si ya lo tenés (por el EAN) o la de la web (`openWebProducto`,
  `GET /api/productos/web/:ean`: les pregunta a las cadenas que falten). No suma nada al catálogo.
- **Escanear un código**: el ícono del código de barras a la derecha del buscador de Inicio y del de
  Productos (`escanearBtnHtml`, `data-escanear`; sólo si hay `getUserMedia`) abre una hoja con la cámara
  (`openEscaner`, `escanerHtml`). Lee EAN/UPC y QR con `BarcodeDetector` si el teléfono lo trae (Chrome en
  Android) o, si no (el iPhone), con **ZXing** (`@zxing/library` 0.21.3 de jsDelivr, con integrity, cargado
  recién al abrir la cámara: `cargarZxing`). `leerCodigo`/`eanDe` (el mismo verificador que `eanValido`; un
  UPC-A va con un 0 adelante; los que empiezan con 2 son del local y no sirven): un EAN abre tu ficha
  (`mismoEan`) o la de la web (`GET /api/productos/web/:ean` → `openWebProducto(r, { completo })`); un QR GS1
  (`/01/<GTIN>`) igual; un QR con texto lo busca en Productos; un link lo dice. Lo que no encuentra lo dice
  debajo y sigue leyendo (el mismo código no se repite antes de `MISMO_CODIGO_MS`). "Escribir el código" y,
  si la cámara la tiene, "Linterna". La cámara se apaga al cerrar la hoja (`pararCamara`).
- **Amigos por link** (`/?amigo=amg_…`, sirve una vez y vence a los 7 días, `LINKS_MAX` 5 vivos).
  Un amigo ve **todos** tus precios de productos y vos los suyos, pero **no los tickets** (el ticket,
  lo pagado, qué más se compró): los tickets son sólo de quien los cargó. La amistad no se hereda.

## Los datos (`lib/schema.mjs`)

- **El catálogo es de todos**: `lugares` (una sucursal, con `ciudad` y `punto_venta` aparte de la
  dirección), `lugar_claves` (todas las claves de cada lugar, `lugarKeys` de `lib/productos.mjs`:
  CUIT —o, sin él, la cadena— + la dirección y + cada punto de venta que apareció; sin ninguno de
  los dos, la cadena entera; la ciudad no entra), `productos` (nombre, marca, medida en g/ml/u, EAN) y `alias` (cómo escribe cada
  cadena un producto: `cadena_key` + `texto_key` → producto; lo último que se confirmó gana).
- **Lo de cada uno**: `tickets` y `precios` (un renglón: cantidad, unidad u/kg, `precio_lista`,
  `importe`, `descuento`, `pagado`, `precio_unit`, `precio_medida`). Un ticket lo ve sólo quien lo
  cargó (`/api/boot` y `GET /api/tickets/:id`, `user_id = ?1`); los precios, también sus amigos
  (`visibles()` de `lib/amigos.mjs`), con `PRECIOS_COLS`: de los de un amigo, sin `ticket_id`, `orden`,
  `cantidad`, `importe` ni `pagado`. En la app, tocar un precio ajeno abre el lugar (`precioAbre`), y
  Lugares sale de los precios (no de los tickets).
- **Lo online** (de todos, `lib/online.mjs`): `online_productos` (cadena + sku, con EAN, precio, `precio_lista`,
  `promos`, `visto_at` —la última vez que la web lo devolvió— y `cambio_at` —desde cuándo tiene ese precio—),
  `online_historial` (un renglón sólo cuando cambia el precio) y `online_consultas` (cuándo se le preguntó a cada
  cadena por cada EAN).
- `lecturas`: cada lectura con Claude, con tokens, costo (`costoUsd`) y tiempo. No se muestra.
- Las fotos **no se guardan**.

## Claude

`lectorConfig()`: el modelo sale de `LECTOR_MODELO` (default `claude-haiku-5-5`; también
`claude-sonnet-5-5` y `claude-opus-5-5`) y el esfuerzo de `LECTOR_ESFUERZO` (default `low`), sin
deploy. Se eligió midiendo (docs/diseno.md): los tres leen bien Carrefour y Nini, y Haiku bajo cuesta
~US$ 0,005 por ticket contra 0,05 de Sonnet y 0,10 de Opus. El modelo sólo COPIA lo impreso (números,
% de IVA, títulos de columnas): las cuentas las hace `limpiarRespuesta` (sumar el IVA de una factura
sin IVA —se reconoce también por una columna "PRECIO SIN I.V.A."—, corregir la cantidad que no cierra
con el importe) y el control de una factura sin IVA va contra su subtotal sin IVA. Opus y Sonnet van con `fallbacks: 'default'` (beta `server-side-fallback-2026-07-01`):
si un clasificador rechaza por error, la API reintenta con otro modelo. Un rechazo, una respuesta
cortada o rota se contestan con su `motivo` (422). La elección del modelo se hace midiendo con
`scripts/medir-modelos.mjs` (fotos reales + `verdad.json`). La key es el secret `ANTHROPIC_API_KEY`.

## Arquitectura

Igual que Gastienzos, sin la herencia de Netlify: un **Worker de Cloudflare** (`worker/index.js`)
rutea `/api/*` a los handlers de `api/` (`(Request) → Response`, cada uno con su
`export const config = { path }`), la lógica pura vive en `lib/` y `public/` se sirve como assets.
**D1** (`lib/db.mjs`: `sql`, `txBatch`; SQLite directo con `?1`), el schema se aplica solo (hash en
`schema_meta`, la guarda viaja en el primer batch). Una columna nueva en una tabla que ya existe va
en su create table y también en `MIGRATIONS` (las ALTER que faltan corren con la versión; lo que no es una ALTER
corre con cada versión nueva del schema, como volver a consultar lo online sin foto). `/api/boot` trae todo lo de los últimos
`BOOT_DIAS` (180) días y las pantallas se arman en memoria; la ficha de un producto pide su
historial entero.

```
public/   index.html (la app en "/"), app.js, styles.css (la capa genérica de "Suave"),
          app.css (lo propio), sw.js, manifest, novedades.json, design-system/
api/      auth-login, auth-callback, auth-logout, boot, amigos, tickets, productos, lugares, compartir
lib/      http, db, schema, auth, cupo, amigos, lector, ticket, productos, catalogo, geo, online
scripts/  bump-ui-version.mjs, medir-modelos.mjs
test/     node --test; los de server contra SQLite real (test/helpers/d1.mjs)
```

## Sistema visual

El de Gastienzos ("Suave"): dark bento, un solo acento lima, Figtree, tarjetas sin borde, radios
grandes, claro/oscuro (sigue al sistema; Ajustes ▸ Apariencia lo fija en
`localStorage['cmp:theme']`). `public/styles.css` es su **capa genérica**, copiada de
`gastos-app/public/styles.css` (tokens, shell mobile con header por vista + tab bar + FAB, rail en
la compu, `.mrow.txrow`, modal/hoja `.catpick`, toast, diálogos `.cdlg`, Ajustes, la capa M3); lo
propio va en `public/app.css`. Reglas: todo por token (nada de hex fuera de `:root`), sin `font-size`
en px, lo elegido nunca en lima lleno (el lima lleno es de las acciones: el "más barato" es
`.chip--best`, tonal), los colores de una persona o un lugar pasan por `fillOf`/`inkOf`.

**El sistema de diseño está publicado en `/design-system`**: carga el mismo `app.js` con
`window.__DS__` (no arranca y deja sus funciones en `window.comparame`) y `ds.js` pinta cada
componente con su función real y datos de ejemplo. **Al crear o cambiar un componente, sumalo a
`public/design-system/ds.js`** (nunca copies su HTML).

## Convenciones

- **Novedad obligatoria**: todo commit que toca `public/` (salvo `novedades.json`) necesita arriba de
  `public/novedades.json` una entrada pendiente `{ "version": "next", "fecha": "", "notas": [...] }`
  (`next` = patch, `next:minor`, `next:major`). Lo exige el pre-commit (`.githooks/pre-commit`,
  `npm run hooks` una vez por clon). Notas cortas, para quien usa la app.
- **VERSION** (semver) en `public/sw.js` y los `?v=` de `index.html`. **Los cambios van directo a
  `main`** (no hay `pre-release`: ese flujo es de Gastienzos) y Cloudflare despliega cada push a
  `main`; por eso, en `main`, el pre-commit **numera la versión en el mismo commit** (junta las
  pendientes con su nivel). En otra rama sólo exige la novedad; `npm run bump -- patch|minor|major`
  la numera a mano. `test/version.test.mjs` verifica que todo esté sincronizado. Un SW nuevo queda en
  waiting y la app ofrece "Actualizar" en un toast.
- **Fechas**: el día del ticket es el de la zona del teléfono (`hoyIso()`, nunca
  `toISOString().slice(0, 10)`).
- `askConfirm` sólo para lo irreversible (borrar un ticket, quitar un amigo, guardar con la suma que
  no da) y para ponerle a un producto el código de uno de la web ("¿Es este producto?").
- Tests: `npm test`. Un cambio de server lleva su test contra SQLite real (`test/flujo.test.mjs`).
