import type { AiVaultScanIssue } from '#shared/ai-vault/contracts/ai-vault-types'
import {
  buildOpenCodeSqliteCandidatePath,
  splitOpenCodeSqliteCandidate
} from '#shared/agent-session/lifecycle/provider-handles/opencode-sqlite-session-path'
import type { SessionFileCandidate } from '../../session-scanner-types'
import type SyncDatabase from '../../../sqlite/sync-database'
import { columnExists, tableExists } from '../../../sqlite/sqlite-schema-probes'
import {
  openCodeDatabaseScanIssue,
  readOpenCodeDatabase
} from '../opencode/sqlite/session-scanner-opencode-sqlite-open'
import { scopedSessionRows } from '../session-scanner-sqlite-scope-rows'

// V2 uses session_v2/session_message tables; guard evolving schemas in shared and channel databases.

const OPENCODE2_SESSION_TABLE = 'session_v2'

type SessionRow = {
  id: string
  time_created: number
  time_updated: number
  directory?: unknown
}

export function canReadOpenCode2Sessions(db: SyncDatabase): boolean {
  return (
    tableExists(db, OPENCODE2_SESSION_TABLE) &&
    columnExists(db, OPENCODE2_SESSION_TABLE, 'time_created') &&
    columnExists(db, OPENCODE2_SESSION_TABLE, 'time_updated')
  )
}

function buildSessionListQuery(db: SyncDatabase, limited: boolean, scoped: boolean): string {
  const parentIdPredicate = columnExists(db, OPENCODE2_SESSION_TABLE, 'parent_id')
    ? 'AND parent_id IS NULL'
    : ''
  const archivedPredicate = columnExists(db, OPENCODE2_SESSION_TABLE, 'time_archived')
    ? 'AND time_archived IS NULL'
    : ''

  const directory =
    scoped && columnExists(db, OPENCODE2_SESSION_TABLE, 'directory') ? ', directory' : ''
  return `SELECT id, time_created, time_updated${directory}
          FROM ${OPENCODE2_SESSION_TABLE}
          WHERE 1=1 ${parentIdPredicate} ${archivedPredicate}
          ORDER BY CASE WHEN time_updated > 0 THEN time_updated ELSE time_created END DESC
          ${limited ? 'LIMIT ?' : ''}`
}

function rowToCandidate(row: SessionRow, dbPath: string): SessionFileCandidate {
  const mtimeMs =
    typeof row.time_updated === 'number' && row.time_updated > 0
      ? row.time_updated
      : row.time_created
  return {
    agent: 'opencode2',
    file: {
      path: buildOpenCodeSqliteCandidatePath(dbPath, row.id),
      mtimeMs,
      modifiedAt: new Date(mtimeMs).toISOString()
    },
    codexHome: null
  }
}

function dedupeAndSortCandidates(candidates: SessionFileCandidate[]): SessionFileCandidate[] {
  const candidatesBySessionId = new Map<string, SessionFileCandidate>()
  for (const candidate of candidates) {
    const parsed = splitOpenCodeSqliteCandidate(candidate.file.path)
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

/** Skip databases without readable v2 session tables; report query failures as scan issues. */
export async function listOpenCode2SqliteSessions(args: {
  dbPaths: readonly string[]
  limit: number
  issues: AiVaultScanIssue[]
  /** Lists only sessions whose directory is in scope, newest `limit` of them. */
  scopePaths?: readonly string[]
}): Promise<SessionFileCandidate[]> {
  const candidates: SessionFileCandidate[] = []
  const scoped = args.scopePaths !== undefined && args.scopePaths.length > 0
  for (const dbPath of args.dbPaths) {
    try {
      const rows = readOpenCodeDatabase({
        dbPath,
        read: (db) => {
          if (!canReadOpenCode2Sessions(db)) {
            return []
          }
          const limited = Number.isFinite(args.limit) && !scoped
          const statement = db.prepare(buildSessionListQuery(db, limited, scoped))
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the query above selects exactly these metadata columns.
          const listed = (
            limited ? statement.all(args.limit) : scoped ? statement.iterate() : statement.all()
          ) as Iterable<SessionRow>
          return scoped && args.scopePaths
            ? scopedSessionRows(listed, args.scopePaths, args.limit, dbPath)
            : Array.from(listed)
        }
      })
      for (const row of rows) {
        candidates.push(rowToCandidate(row, dbPath))
      }
    } catch (err) {
      args.issues.push(openCodeDatabaseScanIssue(dbPath, err, 'opencode2'))
    }
  }
  return dedupeAndSortCandidates(candidates)
}
