// edits the saved session of a stopped test profile (made-up data only). The assembled text is checked against Orca's own hash first
import * as q from './lib.mjs'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
const { log } = q, sha = (s) => createHash('sha256').update(s, 'utf8').digest('hex')
const set = (o, p, v) => { if (!p.length) return v; o ??= {}; o[p[0]] = set(o[p[0]], p.slice(1), v); return o }
export const editSession = (tag, change) => editDomain(tag, 'workspaceSession', change)
export function editDomain(tag, D, change) {
  const db = new DatabaseSync(q.stateFiles(tag).find((f) => /profile-state\.db$/.test(f)))
  const doc = db.prepare('select * from profile_state_documents where domain=?').get(D), meta = db.prepare('select * from profile_state_document_parts_meta where domain=?').get(D)
  let v; if (meta && meta.legacy_revision === doc.revision) { for (const r of db.prepare('select part_key,payload from profile_state_document_parts where domain=? order by ordinal').all(D)) v = set(v, JSON.parse(r.part_key), JSON.parse(r.payload)); const ok = sha(JSON.stringify(v)) === meta.content_hash; log(`saved document read, same hash as Orca's: ${ok}`); if (!ok) { db.close(); throw new Error('hash differs') } } else { v = JSON.parse(doc.payload); log('saved document read from the unsplit row') }
  const did = change(v), text = JSON.stringify(v), rev = Number(db.prepare("select value from profile_state_meta where key='revision'").get().value) + 1
  db.exec('begin'); db.prepare("update profile_state_meta set value=? where key='revision'").run(String(rev)); db.prepare('update profile_state_documents set payload=?,revision=?,content_hash=?,updated_at=? where domain=?').run(text, rev, sha(text), Date.now(), D); db.exec('commit; pragma wal_checkpoint(truncate)'); db.close(); return did
}
export function editOverlay(tag, change) { const f = q.stateFiles(tag).find((f) => /remote-server-desktop-overlay\.json$/.test(f)); if (!f) return 'NO OVERLAY FILE'; const v = JSON.parse(readFileSync(f, 'utf8')), did = change(v); writeFileSync(f, JSON.stringify(v)); return did }
