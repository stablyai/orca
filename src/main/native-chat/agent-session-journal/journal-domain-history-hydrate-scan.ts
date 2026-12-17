import type Database from '../../sqlite/sync-database'
import type { SqliteRow, SqliteStatement } from '../../sqlite/sqlite-statement'
import { JOURNAL_ITEMS_SUBAGENT_GROUP_INDEX_NAME } from './database/journal-submission-window-indexes'

export type JournalDomainHistoryTurnTarget = { minTurnMarkers: number; maxOwnRows: number }

export function windowTargetReached(
  own: number,
  turnMarkers: number,
  limit: number,
  turnTarget?: JournalDomainHistoryTurnTarget
): boolean {
  return turnTarget
    ? (own >= limit && turnMarkers >= turnTarget.minTurnMarkers) || own >= turnTarget.maxOwnRows
    : own >= limit
}

/** Newest-first headers up to the turn target, read on only as far as a selected subagent group reaches. */
export function scanJournalDomainHydrateHeaders(
  db: Database.Database,
  headers: Iterable<SqliteRow>,
  where: string,
  [sessionId, epoch, from, end]: readonly [string, string, number, number, number],
  limit: number,
  target: JournalDomainHistoryTurnTarget
): SqliteRow[] {
  const firstOf = subagentGroupFirstSequence(db, where, [sessionId, epoch], from, end)
  const rows: SqliteRow[] = []
  let groupSeq: number | undefined
  let [groupOwn, groupTurns, own, turns] = [0, 0, 0, 0]
  // Set once the target is met: the oldest sequence the window keeps, as historyWindow derives it.
  let whole: number | undefined
  for (const row of headers) {
    const sequence = Number(row.sequence)
    if (groupSeq !== undefined && sequence !== groupSeq) {
      own += groupOwn
      turns += groupTurns
      if (whole === undefined && groupOwn > 0 && windowTargetReached(own, turns, limit, target)) {
        whole = rows.reduce((oldest, seen) => Math.min(oldest, firstOf(seen)), groupSeq)
      }
      groupOwn = 0
      groupTurns = 0
      if (whole !== undefined && sequence < whole) {
        break
      }
    }
    rows.push(row)
    groupSeq = sequence
    if (whole !== undefined) {
      whole = Math.min(whole, firstOf(row))
    }
    if (row.root === 1 && row.subagent_row === 0) {
      groupOwn += 1
      if (row.turn_marker === 1) {
        groupTurns += 1
      }
    }
  }
  return rows
}

/** The oldest in-range sequence of a row's subagent group, one index seek per group; a journal whose
 *  writer has not built the index yet answers "unknown" so the scan runs to its cap. */
function subagentGroupFirstSequence(
  db: Database.Database,
  where: string,
  prefix: readonly [string, string],
  from: number,
  end: number
): (row: SqliteRow) => number {
  const firsts = new Map<string, number>()
  let oldest: SqliteStatement | null | undefined
  return (row) => {
    if (row.subagent_group_key === null) {
      return Infinity
    }
    const key = String(row.subagent_group_key)
    let first = firsts.get(key)
    if (first === undefined) {
      if (oldest === undefined) {
        oldest = db
          .prepare("SELECT 1 FROM sqlite_master WHERE type='index' AND name=?")
          .get(JOURNAL_ITEMS_SUBAGENT_GROUP_INDEX_NAME)
          ? db.prepare(
              `SELECT sequence FROM journal_items INDEXED BY ${JOURNAL_ITEMS_SUBAGENT_GROUP_INDEX_NAME}
                WHERE ${where} AND subagent_group_key=? AND sequence>=? AND sequence<? ORDER BY sequence LIMIT 1`
            )
          : null
      }
      const found = oldest?.get(...prefix, key, from, end)
      first = oldest === null ? -Infinity : found ? Number(found.sequence) : Infinity
      firsts.set(key, first)
    }
    return first
  }
}
