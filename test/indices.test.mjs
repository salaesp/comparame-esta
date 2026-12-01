// Las búsquedas por EAN de lo online tienen que ir por un índice: en D1 cada fila recorrida
// cuenta para el tope diario de lecturas, y la tarea programada y la lista de productos
// las hacen una vez por producto (una subconsulta correlacionada).
import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { SCHEMA_STATEMENTS, MIGRATIONS } from '../lib/schema.mjs';
import { FOTO_SQL, CONSULTAS_SQL, ONLINE_EAN_SQL, CRON_EANS_SQL } from '../lib/online.mjs';

const ONLINE = /^SCAN (online_\w+|[co])\b/; // c y o: los alias de online_consultas y online_productos

function base() {
  const db = new DatabaseSync(':memory:');
  for (const s of SCHEMA_STATEMENTS) db.exec(s);
  for (const m of MIGRATIONS.filter((m) => !/^alter table/i.test(m))) db.exec(m);
  return db;
}
const plan = (db, q) => db.prepare(`explain query plan ${q}`).all().map((r) => r.detail);

test('lo online se busca por EAN con un índice, nunca recorriendo la tabla', () => {
  const db = base();
  const consultas = {
    tarea: CRON_EANS_SQL,
    foto: `select id, ${FOTO_SQL} from productos where id in (select producto_id from precios where user_id = ?1 and fecha >= ?2)`,
    ficha: CONSULTAS_SQL,
    precios: ONLINE_EAN_SQL,
    lista: `select ean, cadena from online_consultas where ean in (select value from json_each(?1)) and consultado_at > ?2`,
  };
  for (const [k, q] of Object.entries(consultas)) {
    const p = plan(db, q);
    assert.deepEqual(p.filter((d) => ONLINE.test(d)), [], `${k}:\n${p.join('\n')}`);
  }
});

test('una base de antes pierde el índice parcial que no se usaba', () => {
  const db = new DatabaseSync(':memory:');
  for (const s of SCHEMA_STATEMENTS) db.exec(s);
  db.exec("create index online_productos_ean_idx on online_productos (ean) where ean <> ''");
  for (const m of MIGRATIONS.filter((m) => !/^alter table/i.test(m))) db.exec(m);
  const idx = db.prepare("select name from sqlite_schema where type = 'index' and tbl_name = 'online_productos'").all().map((r) => r.name);
  assert.ok(!idx.includes('online_productos_ean_idx'));
  assert.ok(idx.includes('online_productos_ean_disp_idx'));
});
