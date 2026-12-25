// Multi-session bot turn-end reads in one WAL snapshot: avoids O(N) worker round-trips per peer.
import type Database from '../../../sqlite/sync-database'
import {
  type BotMemorySources,
  gatherBotMemorySources
} from '../../../../shared/bots/bot-memory-source'
import {
  type BotMemorySourcesAfter,
  readJournalDomainBotMemorySources
} from './journal-domain-bot-memory-sources'
import { readJournalDomainTurnRanSince } from './journal-domain-send-and-prompt-reads'
import type {
  JournalSqlDatabaseRead,
  JournalSqlDatabaseReadResult
} from './journal-sql-database-read-types'
import { journalChatEpoch } from '../sql-reader/journal-sql-read-transaction'
import { JournalSqlScope } from './journal-sql-scope'

export type JournalSqlBotPeerRead = Extract<
  JournalSqlDatabaseRead,
  { kind: 'turn-overlaps' | 'turns-ran-since' | 'bot-memory-sources-batch' }
>

export function readJournalSqlBotPeer(
  db: Database.Database,
  operation: JournalSqlBotPeerRead
): Extract<JournalSqlDatabaseReadResult, { kind: JournalSqlBotPeerRead['kind'] }> {
  if (operation.kind === 'turn-overlaps') {
    const ran = operation.chats.map(({ sessionId, openedAt }) => {
      const epoch = journalChatEpoch(db, sessionId)
      return epoch === null
        ? null
        : readJournalDomainTurnRanSince(new JournalSqlScope(db, sessionId, epoch), openedAt)
    })
    return { kind: operation.kind, ran }
  }
  return operation.kind === 'turns-ran-since'
    ? {
        kind: 'turns-ran-since',
        ...readJournalSqlTurnsRanSince(
          db,
          operation.sessionIds,
          operation.openedAt,
          operation.limit
        )
      }
    : {
        kind: 'bot-memory-sources-batch',
        ...readJournalSqlBotMemorySourcesBatch(db, operation.sessions)
      }
}

/** Multi-session `turnRanSince` in one WAL snapshot; stops once `limit` matching sessions are found. */
export function readJournalSqlTurnsRanSince(
  db: Database.Database,
  sessionIds: readonly string[],
  openedAt: number | null,
  limit?: number
): { sessionIds: string[]; unconverted: string[] } {
  if (sessionIds.length === 0 || (limit !== undefined && limit <= 0)) {
    return { sessionIds: [], unconverted: [] }
  }
  const epochStmt = db.prepare('SELECT epoch FROM journal_chat_state WHERE session_id=?')
  const ranStmt = db.prepare(`SELECT 1 FROM journal_items INDEXED BY journal_items_kind
    WHERE session_id=? AND epoch=? AND hidden=0 AND kind='turn'
    AND (? IS NULL OR lifecycle_state IS 'running' OR turn_completed_at IS NULL OR turn_completed_at>=?)
    LIMIT 1`)
  const matched: string[] = []
  const unconverted: string[] = []
  for (const sessionId of sessionIds) {
    if (limit !== undefined && matched.length >= limit) {
      break
    }
    const row = epochStmt.get(sessionId)
    if (!row) {
      continue
    }
    if (row.epoch === null) {
      unconverted.push(sessionId)
      continue
    }
    if (ranStmt.get(sessionId, String(row.epoch), openedAt, openedAt) !== undefined) {
      matched.push(sessionId)
    }
  }
  return { sessionIds: matched, unconverted }
}

/** Multi-session `botMemorySources` merged in one WAL snapshot, bounded by `gatherBotMemorySources`. */
export function readJournalSqlBotMemorySourcesBatch(
  db: Database.Database,
  sessions: readonly { sessionId: string; after: BotMemorySourcesAfter }[]
): { sources: BotMemorySources; unconverted: string[] } {
  if (sessions.length === 0) {
    return { sources: { places: [], urls: [] }, unconverted: [] }
  }
  const epochStmt = db.prepare('SELECT epoch FROM journal_chat_state WHERE session_id=?')
  const gathered = gatherBotMemorySources()
  const unconverted: string[] = []
  for (const { sessionId, after } of sessions) {
    const row = epochStmt.get(sessionId)
    if (!row) {
      continue
    }
    if (row.epoch === null) {
      unconverted.push(sessionId)
      continue
    }
    try {
      gathered.sources(
        readJournalDomainBotMemorySources(
          new JournalSqlScope(db, sessionId, String(row.epoch)),
          after
        )
      )
    } catch {
      // Isolate a single corrupt peer so healthy peers' outside sources are never lost.
    }
  }
  return { sources: gathered.read(), unconverted }
}
