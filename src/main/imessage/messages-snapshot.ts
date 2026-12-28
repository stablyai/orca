import { statSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { requireIMessageHost } from './imessage-switch'

export function identity(path: string): string {
  const stat = statSync(path, { bigint: true })
  return `${stat.dev}:${stat.ino}:${stat.birthtimeNs}`
}

export type Source = { db: DatabaseSync; file: string; high: number }

export function withMessagesSnapshot<T>(path: string, work: (source: Source) => T): T {
  requireIMessageHost()
  const file = identity(path)
  const db = new DatabaseSync(path, { readOnly: true })
  try {
    db.exec('PRAGMA query_only = ON; PRAGMA trusted_schema = OFF; PRAGMA busy_timeout = 200; BEGIN')
    const high = db.prepare('SELECT coalesce(max(ROWID),0) AS high FROM message').get()?.high
    if (typeof high !== 'number' || file !== identity(path)) {
      throw new Error('IMESSAGE_DATABASE_CHANGED')
    }
    const result = work({ db, file, high })
    if (file !== identity(path)) {
      throw new Error('IMESSAGE_DATABASE_CHANGED')
    }
    return result
  } finally {
    db.close()
  }
}
