import type SyncDatabase from '../../../main/sqlite/sync-database'

export const KNOWLEDGE_UPLOAD_SCHEMA = `
CREATE TABLE knowledge_uploads (
  request_id TEXT PRIMARY KEY, actor TEXT NOT NULL, scope TEXT NOT NULL, metadata TEXT NOT NULL,
  path TEXT NOT NULL UNIQUE, size INTEGER NOT NULL DEFAULT 0, sha256 TEXT,
  final_offset INTEGER, stage TEXT
);
CREATE TABLE knowledge_upload_chunks (
  request_id TEXT NOT NULL REFERENCES knowledge_uploads(request_id),
  offset INTEGER NOT NULL, bytes BLOB NOT NULL, final INTEGER NOT NULL,
  PRIMARY KEY(request_id,offset)
);`

export function migrateKnowledgeUploads(db: SyncDatabase, version: unknown): void {
  if (version === 1) {
    db.exec('BEGIN IMMEDIATE')
    try {
      db.exec(KNOWLEDGE_UPLOAD_SCHEMA)
      db.prepare('UPDATE knowledge_schema SET version=2 WHERE version=1').run()
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  } else if (version !== 2) {
    throw new Error('Knowledge state schema is unrecognized; recovery review required')
  }
  db.prepare(
    'SELECT request_id,actor,scope,metadata,path,size,sha256,final_offset,stage FROM knowledge_uploads LIMIT 0'
  ).all()
  db.prepare('SELECT request_id,offset,bytes,final FROM knowledge_upload_chunks LIMIT 0').all()
}
