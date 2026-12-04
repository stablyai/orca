import type SyncDatabase from '../../sqlite/sync-database'
import { asRecord } from '../../ai-vault/parsing/session-record-fields'
import type { SessionSearchStateCounts } from './session-search-store-types'

/** Redactions stored across live sessions' messages and titles; a count only, never content. */
export function storedSessionSearchRedactions(db: SyncDatabase): number {
  const total = db
    .prepare(
      `SELECT total(redactions + title_redactions) AS n FROM sessions
       WHERE redactions > 0 OR title_redactions > 0`
    )
    .get()?.n
  return typeof total === 'number' ? total : 0
}

export function readSessionSearchStateCounts(db: SyncDatabase): SessionSearchStateCounts {
  const counts: SessionSearchStateCounts = {
    current: 0,
    due: 0,
    failed: 0,
    sessionsByAgent: sessionsByAgent(db),
    messages: 0,
    redactions: storedSessionSearchRedactions(db)
  }
  for (const row of db.prepare('SELECT state, count(*) AS n FROM files GROUP BY state').all()) {
    const state = asRecord(row)?.state
    if (state === 'current' || state === 'due' || state === 'failed') {
      counts[state] = Number(asRecord(row)?.n ?? 0)
    }
  }
  counts.messages = Number(asRecord(db.prepare('SELECT count(*) AS n FROM messages').get())?.n ?? 0)
  return counts
}

// Count indexed sessions without scanning their messages on every status poll.
function sessionsByAgent(db: SyncDatabase): Record<string, number> {
  const rows = db.prepare('SELECT agent, count(*) AS n FROM sessions GROUP BY agent').all()
  const counts: Record<string, number> = {}
  for (const row of rows) {
    const agent = asRecord(row)?.agent
    const total = asRecord(row)?.n
    if (typeof agent === 'string' && typeof total === 'number') {
      counts[agent] = total
    }
  }
  return counts
}
