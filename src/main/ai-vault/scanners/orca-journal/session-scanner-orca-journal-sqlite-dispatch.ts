import { existsSync } from 'node:fs'
import { performance } from 'node:perf_hooks'
import { isAiVaultAgent, type AiVaultScanIssue } from '#shared/ai-vault/contracts/ai-vault-types'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { extractString } from '#shared/text/trimmed-string'
import { errorMessage } from '#shared/errors/error-message'
import {
  JOURNAL_BUSY_TIMEOUT_MS,
  journalDatabaseHoldsAgentSessions
} from '../../../native-chat/agent-session-journal/database/journal-database-saved-chats'
import { JOURNAL_READ_SNAPSHOT_SLOW_MS } from '../../../native-chat/agent-session-journal/sql-reader/journal-read-snapshot-span'
import { tableExists } from '../../../sqlite/sqlite-schema-probes'
import Database from '../../../sqlite/sync-database'
import { asRecord } from '../../parsing/session-record-fields'
import {
  openCodeDatabaseScanIssue,
  readOpenCodeDatabase
} from '../opencode/sqlite/session-scanner-opencode-sqlite-open'
import {
  resolveOrcaJournalRecordCwd,
  type OrcaJournalDiscoveryRow,
  type OrcaJournalDiscoverValue,
  type OrcaJournalSqliteRequest,
  type OrcaJournalSqliteResponse
} from './orca-journal-sqlite-protocol'
import {
  discoverOrcaJournalCached,
  FORGOTTEN_CHAT_PREFIX,
  hasJournalDiscoveryTables,
  normalizeJournalTimestamp,
  type CachedJournalStateEntry
} from './session-scanner-orca-journal-discovery-cache'
import { captureOrcaJournalSqliteSession } from './session-scanner-orca-journal-sqlite-capture'
import { parseOrcaJournalSqliteSession } from './session-scanner-orca-journal-sqlite-read'

export const ORCA_JOURNAL_DISCOVERY_PAGE_SIZE = 64

type DiscoveryBatch = {
  db: Database
  sessionIds: readonly string[]
  entries: Map<string, CachedJournalStateEntry>
}

function withDiscoveryDatabase<T>(args: {
  db?: Database
  dbPath: string
  read: (db: Database) => T
}): T {
  return args.db
    ? args.read(args.db)
    : readOpenCodeDatabase({ dbPath: args.dbPath, read: args.read })
}

type DiscoveryReadArgs = {
  dbPath: string
  folderWorkspacePathsById?: Readonly<Record<string, string>>
  taskFolderRootsByWorkspaceId?: Readonly<Record<string, string>>
  pageSize?: number
  onSnapshot?: (durationMs: number) => void
  isCancelled?: () => boolean
}

type DiscoveryInternalResult = { value: OrcaJournalDiscoverValue; cancelled: boolean }

function readOrcaJournalDiscoveryInternal(
  args: DiscoveryReadArgs & { batch?: DiscoveryBatch }
): DiscoveryInternalResult {
  const { batch } = args
  if (args.isCancelled?.()) {
    return { value: { rows: [], issues: [] }, cancelled: true }
  }
  if (!batch && !existsSync(args.dbPath)) {
    return { value: { rows: [], issues: [] }, cancelled: false }
  }
  const pageSize = Math.max(1, Math.floor(args.pageSize ?? ORCA_JOURNAL_DISCOVERY_PAGE_SIZE))
  const issues: AiVaultScanIssue[] = []
  let cancelled = false
  try {
    const rows = withDiscoveryDatabase({
      db: batch?.db,
      dbPath: args.dbPath,
      read: (db) => {
        if (!batch && !hasJournalDiscoveryTables(db)) {
          return []
        }
        const hasMeta = !batch && tableExists(db, 'agent_session_store_meta')
        const forgottenFilter = hasMeta
          ? `AND NOT EXISTS (SELECT 1 FROM agent_session_store_meta m WHERE m.key = '${FORGOTTEN_CHAT_PREFIX}' || r.session_id)`
          : ''
        // Page by session_id keyset so each statement releases its WAL read snapshot between pages.
        // kind = 'message' already implies the kind NOT IN filter, but SQLite needs it to use journal_items_send_place.
        const prepareQuery = (keyFilter: string, tailSql: string) =>
          db.prepare(`
          SELECT
            r.session_id AS session_id,
            r.adopted_native_id AS native_id,
            json_extract(r.record_json, '$.provider') AS provider,
            json_extract(r.record_json, '$.location.executionHostId') AS execution_host_id,
            json_extract(r.record_json, '$.location.workspaceId') AS workspace_id,
            json_extract(r.record_json, '$.location.workspaceKind') AS workspace_kind,
            json_extract(r.record_json, '$.launchDirectory') AS launch_directory,
            json_extract(r.record_json, '$.updatedAt') AS record_updated_at,
            json_extract(r.record_json, '$.createdAt') AS record_created_at,
            c.epoch AS epoch,
            c.last_sequence AS last_sequence,
            c.last_activity_at AS last_activity_at
          FROM agent_session_records AS r
          JOIN journal_chat_state AS c ON c.session_id = r.session_id
          WHERE ${keyFilter}
            AND c.epoch IS NOT NULL
            AND c.last_sequence > 0
            AND (CASE WHEN json_valid(r.record_json) THEN json_extract(r.record_json, '$.location.executionHostId') END) = ?
            ${forgottenFilter}
            AND EXISTS (
              SELECT 1 FROM journal_items AS i
              WHERE i.session_id = r.session_id
                AND i.epoch = c.epoch
                AND i.hidden = 0
                AND (i.kind IS NULL OR i.kind NOT IN ('tool-call', 'diff'))
                AND i.root = 1
                AND i.kind = 'message'
                AND i.message_role IN ('user', 'assistant')
                AND i.sequence > COALESCE(
                  (
                    SELECT MAX(cc.sequence) FROM journal_items AS cc
                    WHERE cc.session_id = r.session_id
                      AND cc.epoch = c.epoch
                      AND cc.hidden = 0
                      AND cc.context_clear = 1
                  ),
                  -1
                )
            )
          ${tailSql}
        `)
        const found: OrcaJournalDiscoveryRow[] = []
        let keysetStmt: ReturnType<Database['prepare']> | null = null
        let fullBatchStmt: ReturnType<Database['prepare']> | null = null
        let afterSessionId = ''
        let batchOffset = 0
        for (;;) {
          if (args.isCancelled?.()) {
            cancelled = true
            break
          }
          const chunk = batch ? batch.sessionIds.slice(batchOffset, batchOffset + pageSize) : null
          if (chunk && chunk.length === 0) {
            break
          }
          const startedAt = performance.now()
          let page: unknown[]
          try {
            if (chunk) {
              const makeStmt = () =>
                prepareQuery(`r.session_id IN (${chunk.map(() => '?').join(', ')})`, '')
              const stmt = chunk.length === pageSize ? (fullBatchStmt ??= makeStmt()) : makeStmt()
              page = stmt.all(...chunk, LOCAL_EXECUTION_HOST_ID)
            } else {
              keysetStmt ??= prepareQuery('c.session_id > ?', 'ORDER BY c.session_id LIMIT ?')
              page = keysetStmt.all(afterSessionId, LOCAL_EXECUTION_HOST_ID, pageSize)
            }
          } finally {
            args.onSnapshot?.(performance.now() - startedAt)
          }
          if (args.isCancelled?.()) {
            cancelled = true
            break
          }
          for (const raw of page) {
            const row = asRecord(raw)
            if (!row) {
              continue
            }
            const sessionId = extractString(row.session_id)
            const provider = extractString(row.provider)
            const hostId = extractString(row.execution_host_id)
            const epoch = typeof row.epoch === 'string' ? row.epoch : null
            if (
              !sessionId ||
              !provider ||
              epoch === null ||
              hostId !== LOCAL_EXECUTION_HOST_ID ||
              !isAiVaultAgent(provider)
            ) {
              continue
            }
            const cwd = resolveOrcaJournalRecordCwd(
              extractString(row.launch_directory),
              extractString(row.workspace_id),
              extractString(row.workspace_kind),
              args.folderWorkspacePathsById,
              args.taskFolderRootsByWorkspaceId
            )
            const lastActivityAt = normalizeJournalTimestamp(row.last_activity_at)
            const mtimeMs = Math.max(
              lastActivityAt,
              normalizeJournalTimestamp(row.record_updated_at),
              normalizeJournalTimestamp(row.record_created_at)
            )
            const entryRow: OrcaJournalDiscoveryRow = {
              sessionId,
              nativeId: extractString(row.native_id),
              agent: provider,
              cwd,
              mtimeMs,
              lastSequence: Math.max(0, normalizeJournalTimestamp(row.last_sequence))
            }
            found.push(entryRow)
            batch?.entries.set(sessionId, {
              epoch,
              lastSequence: entryRow.lastSequence,
              lastActivityAt,
              row: entryRow
            })
          }
          if (chunk) {
            batchOffset += chunk.length
            continue
          }
          if (page.length < pageSize) {
            break
          }
          const lastRaw = asRecord(page.at(-1))
          const nextAfter = typeof lastRaw?.session_id === 'string' ? lastRaw.session_id : null
          if (
            nextAfter === null ||
            Buffer.compare(Buffer.from(nextAfter), Buffer.from(afterSessionId)) <= 0
          ) {
            break
          }
          afterSessionId = nextAfter
        }
        return found
      }
    })
    return { value: { rows, issues }, cancelled }
  } catch (error) {
    if (batch) {
      throw error
    }
    issues.push(openCodeDatabaseScanIssue(args.dbPath, error, 'devin'))
    return { value: { rows: [], issues }, cancelled: false }
  }
}

export function readOrcaJournalDiscoveryRows(args: DiscoveryReadArgs): OrcaJournalDiscoverValue {
  return readOrcaJournalDiscoveryInternal(args).value
}

function slowSnapshotField(maxSnapshotMs: number): { maxSnapshotMs?: number } {
  return maxSnapshotMs >= JOURNAL_READ_SNAPSHOT_SLOW_MS ? { maxSnapshotMs } : {}
}

export function handleOrcaJournalSqliteRequest(
  request: OrcaJournalSqliteRequest,
  isCancelled?: () => boolean
): OrcaJournalSqliteResponse {
  if (isCancelled?.()) {
    return { id: request.id, ok: false, error: 'Orca journal SQLite request cancelled' }
  }
  let maxSnapshotMs = 0
  const onSnapshot = (durationMs: number): void => {
    if (durationMs > maxSnapshotMs) {
      maxSnapshotMs = durationMs
    }
  }
  try {
    switch (request.kind) {
      case 'orcaJournalDiscover': {
        const value = discoverOrcaJournalCached({
          request,
          onSnapshot,
          isCancelled,
          readDirtyRows: (db, sessionIds, entries) =>
            readOrcaJournalDiscoveryInternal({
              dbPath: request.dbPath,
              folderWorkspacePathsById: request.folderWorkspacePathsById,
              taskFolderRootsByWorkspaceId: request.taskFolderRootsByWorkspaceId,
              onSnapshot,
              isCancelled,
              batch: { db, sessionIds, entries }
            }).cancelled
        })
        return {
          id: request.id,
          ok: true,
          kind: 'orcaJournalDiscover',
          value,
          ...slowSnapshotField(maxSnapshotMs)
        }
      }
      case 'orcaJournalParse': {
        const value = parseOrcaJournalSqliteSession({
          dbPath: request.dbPath,
          orcaSessionId: request.orcaSessionId,
          platform: request.platform,
          fullFirstUserPrompt: request.fullFirstUserPrompt,
          folderWorkspacePathsById: request.folderWorkspacePathsById,
          taskFolderRootsByWorkspaceId: request.taskFolderRootsByWorkspaceId,
          onSnapshot,
          isCancelled
        })
        return {
          id: request.id,
          ok: true,
          kind: 'orcaJournalParse',
          value,
          ...slowSnapshotField(maxSnapshotMs)
        }
      }
      case 'orcaJournalCapture': {
        const value = captureOrcaJournalSqliteSession({
          dbPath: request.dbPath,
          orcaSessionId: request.orcaSessionId,
          platform: request.platform,
          folderWorkspacePathsById: request.folderWorkspacePathsById,
          taskFolderRootsByWorkspaceId: request.taskFolderRootsByWorkspaceId,
          resume: request.resume,
          onSnapshot,
          isCancelled
        })
        return {
          id: request.id,
          ok: true,
          kind: 'orcaJournalCapture',
          value,
          ...slowSnapshotField(maxSnapshotMs)
        }
      }
      case 'orcaJournalHoldsChats':
        return {
          id: request.id,
          ok: true,
          kind: 'orcaJournalHoldsChats',
          value: journalFileMayHoldChats(request.dbPath, isCancelled)
        }
    }
  } catch (err) {
    return {
      id: request.id,
      ok: false,
      error: errorMessage(err),
      ...slowSnapshotField(maxSnapshotMs)
    }
  }
}

/** For deletion checks: a legacy journal not yet converted has history but no record tables, so it counts too. */
function journalFileMayHoldChats(databasePath: string, isCancelled?: () => boolean): boolean {
  if (isCancelled?.()) {
    return false
  }
  const db = new Database(databasePath, {
    readonly: true,
    fileMustExist: true,
    timeout: JOURNAL_BUSY_TIMEOUT_MS
  })
  try {
    if (journalDatabaseHoldsAgentSessions(db)) {
      return true
    }
    if (isCancelled?.()) {
      return false
    }
    return (
      !tableExists(db, 'agent_session_records') &&
      tableExists(db, 'journal_sessions') &&
      db.prepare('SELECT 1 FROM journal_sessions LIMIT 1').get() !== undefined
    )
  } finally {
    db.close()
  }
}
