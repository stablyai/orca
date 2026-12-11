import type SyncDatabase from '../../sqlite/sync-database'
import type { SessionRow } from './session-search-hit-ranking'
import type { RetrievalScope } from './session-search-retrieval'

const RECENT_PAGE_ROWS = 512
const RECENT_SCAN_FACTOR = 20

/** Two-phase keyset pagination over (updated_at, id) avoids O(K^2) OFFSET scans while preserving NULLS LAST order. */
export function queryRecentSessionsKeyset(
  db: SyncDatabase,
  sessionColumnList: string,
  scope: RetrievalScope
): { sessions: SessionRow[]; incomplete: boolean } {
  const { conditions, values } = scope.filter
  const whereWith = (extra: string): string => `WHERE ${[...conditions, extra].join(' AND ')}`
  const firstNonNullPage = db.prepare(
    `SELECT ${sessionColumnList} FROM sessions ${whereWith('updated_at IS NOT NULL')}
     ORDER BY updated_at DESC, id DESC LIMIT ?`
  )
  const nextNonNullPage = db.prepare(
    `SELECT ${sessionColumnList} FROM sessions ${whereWith(
      'updated_at IS NOT NULL AND (updated_at < ? OR (updated_at = ? AND id < ?))'
    )}
     ORDER BY updated_at DESC, id DESC LIMIT ?`
  )
  const firstNullPage = db.prepare(
    `SELECT ${sessionColumnList} FROM sessions ${whereWith('updated_at IS NULL')}
     ORDER BY id DESC LIMIT ?`
  )
  const nextNullPage = db.prepare(
    `SELECT ${sessionColumnList} FROM sessions ${whereWith('updated_at IS NULL AND id < ?')}
     ORDER BY id DESC LIMIT ?`
  )
  const ceiling = scope.candidateLimit * RECENT_SCAN_FACTOR
  const sessions: SessionRow[] = []
  let scanned = 0
  let incomplete = false
  let nullPhase = false
  let cursorUpdatedAt: string | undefined
  let cursorId: number | undefined
  while (sessions.length < scope.candidateLimit) {
    if (scanned >= ceiling) {
      incomplete = true
      break
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: query selects SESSION_COLUMN_LIST from sessions.
    const rows = (
      !nullPhase
        ? cursorUpdatedAt === undefined
          ? firstNonNullPage.all(...values, RECENT_PAGE_ROWS)
          : nextNonNullPage.all(
              ...values,
              cursorUpdatedAt,
              cursorUpdatedAt,
              cursorId!,
              RECENT_PAGE_ROWS
            )
        : cursorId === undefined
          ? firstNullPage.all(...values, RECENT_PAGE_ROWS)
          : nextNullPage.all(...values, cursorId, RECENT_PAGE_ROWS)
    ) as SessionRow[]
    if (rows.length === 0) {
      if (!nullPhase) {
        nullPhase = true
        cursorId = undefined
        continue
      }
      break
    }
    scanned += rows.length
    for (const row of rows) {
      if (sessions.length < scope.candidateLimit && scope.matchesOperators(row)) {
        sessions.push(row)
      }
    }
    const last = rows.at(-1)!
    if (!nullPhase) {
      if (rows.length < RECENT_PAGE_ROWS) {
        nullPhase = true
        cursorId = undefined
      } else {
        cursorUpdatedAt = last.updated_at ?? undefined
        cursorId = last.id
      }
    } else {
      if (rows.length < RECENT_PAGE_ROWS) {
        break
      }
      cursorId = last.id
    }
  }
  return { sessions, incomplete: incomplete || sessions.length >= scope.candidateLimit }
}
