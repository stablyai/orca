import { vibeUsageHash } from './live-usage-index'
import { ledgerTransaction, openVibeLedger } from './ledger-database'
import type { MistralVibeUsageParsedEvent } from './types'

/** Shared-session recovery evidence stays beside its owning ledger, outside the JSON rollup cache. */
export async function saveVibeRecoveryCopy(
  userData: string,
  home: string,
  id: string,
  revision: string,
  events: MistralVibeUsageParsedEvent[]
): Promise<void> {
  const db = (await openVibeLedger(userData, home, true, true))!
  try {
    if (db.prepare('SELECT revision FROM sessions WHERE id=?').get(id)?.revision === revision) {
      return
    }
    ledgerTransaction(db, () => {
      const remaining = new Set(
        db
          .prepare('SELECT path FROM legacy WHERE session_id=?')
          .all(id)
          .map((row) => String(row.path))
      )
      const insert = db.prepare(
        'INSERT OR IGNORE INTO legacy(path,fingerprint,session_id,body) VALUES(?,?,?,?)'
      )
      for (const { rates: _rates, ...event } of events) {
        const body = JSON.stringify(event)
        const path = vibeUsageHash(body)
        if (!remaining.delete(path)) {
          insert.run(path, '', id, body)
        }
      }
      const remove = db.prepare('DELETE FROM legacy WHERE path=?')
      for (const path of remaining) {
        remove.run(path)
      }
      db.prepare('INSERT OR REPLACE INTO sessions(id,revision) VALUES(?,?)').run(id, revision)
    })
  } finally {
    db.close()
  }
}

export async function readVibeRecoveryCopy(
  userData: string,
  home: string,
  id: string,
  revision: string
): Promise<MistralVibeUsageParsedEvent[] | undefined> {
  try {
    const db = await openVibeLedger(userData, home, false, true)
    if (!db) {
      return undefined
    }
    try {
      if (db.prepare('SELECT revision FROM sessions WHERE id=?').get(id)?.revision !== revision) {
        return undefined
      }
      return db
        .prepare('SELECT body FROM legacy WHERE session_id=?')
        .all(id)
        .map((row) => JSON.parse(String(row.body)))
    } finally {
      db.close()
    }
  } catch {
    return undefined
  }
}
