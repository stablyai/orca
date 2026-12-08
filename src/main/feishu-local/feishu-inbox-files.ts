import { createHash } from 'node:crypto'
import type Database from '../sqlite/sync-database'

export function markFeishuReplyUploaded(
  db: Database.Database,
  account: string,
  mid: string,
  key: string
): void {
  const row = db
    .prepare('SELECT bytes FROM reply_files WHERE account=? AND mid=?')
    .get(account, mid)
  if (row?.bytes instanceof Uint8Array) {
    const digest = createHash('sha256').update(row.bytes).digest('hex')
    db.prepare(
      'UPDATE reply_files SET file_key=?,sha256=?,bytes=NULL WHERE account=? AND mid=? AND file_key IS NULL'
    ).run(key, digest, account, mid)
  }
}

export function markFeishuReplyFilePosted(
  db: Database.Database,
  account: string,
  mid: string
): void {
  db.prepare('UPDATE reply_files SET posted=1 WHERE account=? AND mid=?').run(account, mid)
}
