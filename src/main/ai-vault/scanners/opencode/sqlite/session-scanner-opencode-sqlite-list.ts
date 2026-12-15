import { basename } from 'node:path'
import { selectedSqliteSessionId } from '../../../session-scanner-selection'
import type { AiVaultScanIssue } from '../../../../../shared/ai-vault/contracts/ai-vault-types'
import { isOpenCodeV2DatabaseName } from '../../../../../shared/agent-session/lifecycle/provider-handles/opencode-database-name'
import {
  buildOpenCodeSqliteCandidatePath,
  splitOpenCodeSqliteCandidate
} from '../../../../../shared/agent-session/lifecycle/provider-handles/opencode-sqlite-session-path'
import {
  openCodeDatabaseScanIssue,
  readOpenCodeDatabase
} from './session-scanner-opencode-sqlite-open'
import type { SessionFileCandidate } from '../../../session-scanner-types'
import type SyncDatabase from '../../../../sqlite/sync-database'
import { scopedSessionRows } from '../../session-scanner-sqlite-scope-rows'
import { columnExists, tableExists } from '../../../../opencode-usage/schema-helpers'
import { canReadOpenCode2Sessions } from '../../opencode2/session-scanner-opencode2-sqlite-list'

// Keeps each IN list well under SQLite's bound-parameter limit.
const SESSION_ID_LOOKUP_CHUNK = 500

type SessionRow = {
  id: string
  time_created: number
  time_updated: number
  directory?: unknown
}

function canReadOpenCodeSessions(db: SyncDatabase): boolean {
  return (
    tableExists(db, 'session') &&
    columnExists(db, 'session', 'time_created') &&
    columnExists(db, 'session', 'time_updated')
  )
}

function buildSessionListQuery(
  db: SyncDatabase,
  agent: 'opencode' | 'zcode',
  limited: boolean,
  scoped: boolean,
  importedIntoV2: boolean,
  selected: boolean
): string {
  const parentIdPredicate = columnExists(db, 'session', 'parent_id') ? 'AND parent_id IS NULL' : ''
  const archivedPredicate = columnExists(db, 'session', 'time_archived')
    ? 'AND time_archived IS NULL'
    : ''
  // Defer rows the opencode2 scanner lists, or both churn the same key (#52576). ZCode has no v2 scanner.
  const migratedToV2Predicate =
    agent === 'opencode' && canReadOpenCode2Sessions(db)
      ? 'AND NOT EXISTS (SELECT 1 FROM session_v2 WHERE session_v2.id = session.id)'
      : ''

  // Discovery needs identity and recency; defer message blobs and unused metadata until parsing.
  const directory = scoped && columnExists(db, 'session', 'directory') ? ', directory' : ''
  return `SELECT id, time_created, time_updated${directory}
          FROM session
          WHERE 1=1 ${parentIdPredicate} ${archivedPredicate} ${migratedToV2Predicate}
            ${importedIntoV2 ? 'AND (time_created > ? OR time_updated > ?)' : ''}
            ${selected ? 'AND id = ?' : ''}
          ORDER BY CASE WHEN time_updated > 0 THEN time_updated ELSE time_created END DESC
          ${limited ? 'LIMIT ?' : ''}`
}

/** When OpenCode 2.x finished importing V1 rows, or null if it has not (or the store predates kv). */
function openCodeV1MigrationCompletedAt(db: SyncDatabase): number | null {
  if (
    !tableExists(db, 'kv') ||
    !['key', 'value', 'time_updated'].every((column) => columnExists(db, 'kv', column))
  ) {
    return null
  }
  const row: unknown = db
    .prepare("SELECT value, time_updated FROM kv WHERE key = 'migration.v1-v2' LIMIT 1")
    .get()
  if (
    typeof row !== 'object' ||
    row === null ||
    !('value' in row) ||
    typeof row.value !== 'string' ||
    !('time_updated' in row) ||
    typeof row.time_updated !== 'number'
  ) {
    return null
  }
  try {
    const parsed: unknown = JSON.parse(row.value)
    return typeof parsed === 'object' &&
      parsed !== null &&
      'phase' in parsed &&
      parsed.phase === 'completed'
      ? row.time_updated
      : null
  } catch {
    return null
  }
}

function readSessionRows(
  db: SyncDatabase,
  agent: 'opencode' | 'zcode',
  limit: number,
  scopePaths: readonly string[] | undefined,
  dbPath: string,
  selectedSessionId?: string
): SessionRow[] {
  if (!canReadOpenCodeSessions(db)) {
    return []
  }
  // OpenCode 2.x imports V1 rows into session_v2 but leaves the legacy table, so deleting a V2 row
  // would resurrect its stale V1 copy. Rows 1.x wrote after the import exist only here and stay listed.
  const migratedAt = agent === 'opencode' ? openCodeV1MigrationCompletedAt(db) : null
  const selected = selectedSessionId !== undefined
  const scoped = !selected && scopePaths !== undefined && scopePaths.length > 0
  const limited = !selected && Number.isFinite(limit) && !scoped
  const statement = db.prepare(
    buildSessionListQuery(db, agent, limited, scoped, migratedAt !== null, selected)
  )
  const params = [
    ...(migratedAt !== null ? [migratedAt, migratedAt] : []),
    ...(selected ? [selectedSessionId] : []),
    ...(limited ? [limit] : [])
  ]
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the query above selects exactly these columns.
  const rows = (
    scoped ? statement.iterate(...params) : statement.all(...params)
  ) as Iterable<SessionRow>
  return scoped && scopePaths
    ? scopedSessionRows(rows, scopePaths, limit, dbPath)
    : Array.from(rows)
}

function rowToCandidate(
  row: SessionRow,
  dbPath: string,
  agent: 'opencode' | 'zcode'
): SessionFileCandidate {
  const mtimeMs =
    typeof row.time_updated === 'number' && row.time_updated > 0
      ? row.time_updated
      : row.time_created
  return {
    agent,
    file: {
      path: buildOpenCodeSqliteCandidatePath(dbPath, row.id),
      mtimeMs,
      modifiedAt: new Date(mtimeMs).toISOString()
    },
    codexHome: null
  }
}

function dedupeAndSortSqliteCandidates(
  candidates: SessionFileCandidate[],
  agent: 'opencode' | 'zcode'
): SessionFileCandidate[] {
  const candidatesBySessionId = new Map<string, SessionFileCandidate>()
  for (const candidate of candidates) {
    const parsed = splitOpenCodeSqliteCandidate(candidate.file.path, agent)
    if (!parsed) {
      continue
    }
    const previous = candidatesBySessionId.get(parsed.sessionId)
    if (!previous || candidate.file.mtimeMs > previous.file.mtimeMs) {
      candidatesBySessionId.set(parsed.sessionId, candidate)
    }
  }
  return [...candidatesBySessionId.values()].sort((left, right) => {
    return right.file.mtimeMs - left.file.mtimeMs
  })
}

/** List synthetic db#session candidates; skip absent session schemas and report database failures as scan issues. */
export async function listOpenCodeSqliteSessions(args: {
  dbPaths: readonly string[]
  limit: number
  issues: AiVaultScanIssue[]
  agent?: 'opencode' | 'zcode'
  selectedSessionId?: string
  /** Lists only sessions whose directory is in scope, newest `limit` of them. */
  scopePaths?: readonly string[]
}): Promise<SessionFileCandidate[]> {
  const candidates: SessionFileCandidate[] = []
  const agent = args.agent ?? 'opencode'
  for (const dbPath of args.dbPaths) {
    try {
      const rows = readOpenCodeDatabase({
        dbPath,
        read: (db) => {
          const rows = readSessionRows(db, agent, args.limit, args.scopePaths, dbPath)
          const selected = selectedSqliteSessionId(args.selectedSessionId, agent, dbPath)
          if (selected && !rows.some((row) => row.id === selected)) {
            const row = readSessionRows(db, agent, 1, undefined, dbPath, selected)[0]
            if (
              row &&
              typeof row.id === 'string' &&
              typeof row.time_created === 'number' &&
              typeof row.time_updated === 'number'
            ) {
              rows.push({
                id: row.id,
                time_created: row.time_created,
                time_updated: row.time_updated
              })
            }
          }
          return rows
        }
      })
      for (const row of rows) {
        candidates.push(rowToCandidate(row, dbPath, agent))
      }
    } catch (err) {
      args.issues.push(openCodeDatabaseScanIssue(dbPath, err, agent))
    }
  }
  return dedupeAndSortSqliteCandidates(candidates, agent)
}

/** The given IDs the listings' session tables hold, however far past the list limit they sit. */
export function readStoredOpenCodeSessionIds(
  dbPath: string,
  sessionIds: readonly string[]
): string[] {
  return readOpenCodeDatabase({
    dbPath,
    read: (db) => {
      // Unlike the listings, this skips the parent_id and time_archived filters, so legacy JSON
      // for archived or child sessions is hidden too, as OpenCode hides them.
      const v2Only = isOpenCodeV2DatabaseName(basename(dbPath))
      const tables = [
        ...(!v2Only && canReadOpenCodeSessions(db) ? ['session'] : []),
        ...(canReadOpenCode2Sessions(db) ? ['session_v2'] : [])
      ]
      const stored: string[] = []
      for (let start = 0; start < sessionIds.length; start += SESSION_ID_LOOKUP_CHUNK) {
        const chunk = sessionIds.slice(start, start + SESSION_ID_LOOKUP_CHUNK)
        const marks = chunk.map(() => '?').join(',')
        for (const table of tables) {
          const rows = db.prepare(`SELECT id FROM ${table} WHERE id IN (${marks})`).all(...chunk)
          for (const row of rows) {
            if (typeof row.id === 'string') {
              stored.push(row.id)
            }
          }
        }
      }
      return stored
    }
  })
}
