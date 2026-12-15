import { existsSync } from 'node:fs'
import { performance } from 'node:perf_hooks'
import {
  isAiVaultAgent,
  type AiVaultScanIssue
} from '../../../../shared/ai-vault/contracts/ai-vault-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { extractString } from '../../../../shared/text/trimmed-string'
import { JOURNAL_READ_SNAPSHOT_SLOW_MS } from '../../../native-chat/agent-session-journal/journal-read-snapshot-span'
import { tableExists } from '../../../opencode-usage/schema-helpers'
import { asRecord } from '../../parsing/session-record-fields'
import {
  openCodeDatabaseScanIssue,
  readOpenCodeDatabase
} from '../opencode/sqlite/session-scanner-opencode-sqlite-open'
import {
<<<<<<< HEAD:src/main/ai-vault/scanners/topo-journal/session-scanner-topo-journal-sqlite-dispatch.ts
  resolveTopoJournalRecordCwd,
  type TopoJournalDiscoveryRow,
  type TopoJournalDiscoverValue,
  type TopoJournalSqliteRequest,
  type TopoJournalSqliteResponse
} from './topo-journal-sqlite-protocol'
import {
  captureTopoJournalSqliteSession,
  parseTopoJournalSqliteSession
} from './session-scanner-topo-journal-sqlite-read'
=======
  resolveOrcaJournalRecordCwd,
  type OrcaJournalDiscoveryRow,
  type OrcaJournalDiscoverValue,
  type OrcaJournalSqliteRequest,
  type OrcaJournalSqliteResponse
} from './orca-journal-sqlite-protocol'
import { captureOrcaJournalSqliteSession } from './session-scanner-orca-journal-sqlite-capture'
import { parseOrcaJournalSqliteSession } from './session-scanner-orca-journal-sqlite-read'
>>>>>>> f3ba9f737172b9425c9da3a11b6c4c86387aad32:src/main/ai-vault/scanners/orca-journal/session-scanner-orca-journal-sqlite-dispatch.ts

const FORGOTTEN_CHAT_PREFIX = 'journal.forgotten-chat:'
export const TOPO_JOURNAL_DISCOVERY_PAGE_SIZE = 256

export function readTopoJournalDiscoveryRows(args: {
  dbPath: string
  folderWorkspacePathsById?: Readonly<Record<string, string>>
  pageSize?: number
  onSnapshot?: (durationMs: number) => void
}): TopoJournalDiscoverValue {
  if (!existsSync(args.dbPath)) {
    return { rows: [], issues: [] }
  }
  const pageSize = Math.max(1, Math.floor(args.pageSize ?? TOPO_JOURNAL_DISCOVERY_PAGE_SIZE))
  const issues: AiVaultScanIssue[] = []
  try {
    const rows = readOpenCodeDatabase({
      dbPath: args.dbPath,
      read: (db) => {
        if (
          !tableExists(db, 'agent_session_records') ||
          !tableExists(db, 'journal_chat_state') ||
          !tableExists(db, 'journal_items')
        ) {
          return []
        }
        const hasMeta = tableExists(db, 'agent_session_store_meta')
        const forgottenFilter = hasMeta
          ? `AND NOT EXISTS (SELECT 1 FROM agent_session_store_meta m WHERE m.key = '${FORGOTTEN_CHAT_PREFIX}' || r.session_id)`
          : ''
        // Page by session_id keyset so each statement releases its WAL read snapshot between pages.
        const statement = db.prepare(`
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
            c.last_sequence AS last_sequence,
            c.last_activity_at AS last_activity_at
          FROM agent_session_records AS r
          JOIN journal_chat_state AS c ON c.session_id = r.session_id
          WHERE c.session_id > ?
            AND c.epoch IS NOT NULL
            AND c.last_sequence > 0
            AND json_valid(r.record_json)
            ${forgottenFilter}
            AND EXISTS (
              SELECT 1 FROM journal_items AS i
              WHERE i.session_id = r.session_id
                AND i.epoch = c.epoch
                AND i.hidden = 0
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
          ORDER BY c.session_id
          LIMIT ?
        `)
        const found: TopoJournalDiscoveryRow[] = []
        let afterSessionId = ''
        for (;;) {
          const startedAt = performance.now()
          let page: unknown[]
          try {
            page = statement.all(afterSessionId, pageSize)
          } finally {
            args.onSnapshot?.(performance.now() - startedAt)
          }
          for (const raw of page) {
            const row = asRecord(raw)
            const sessionId = row ? extractString(row.session_id) : null
            const provider = row ? extractString(row.provider) : null
            const hostId = row ? extractString(row.execution_host_id) : null
            if (
              !row ||
              !sessionId ||
              !provider ||
              hostId !== LOCAL_EXECUTION_HOST_ID ||
              !isAiVaultAgent(provider)
            ) {
              continue
            }
            const cwd = resolveTopoJournalRecordCwd(
              extractString(row.launch_directory),
              extractString(row.workspace_id),
              extractString(row.workspace_kind),
              args.folderWorkspacePathsById
            )
            const lastActivity = Number(row.last_activity_at ?? 0)
            const recordUpdated = Number(row.record_updated_at ?? 0)
            const recordCreated = Number(row.record_created_at ?? 0)
            const mtimeMs = Math.max(
              Number.isFinite(lastActivity) ? lastActivity : 0,
              Number.isFinite(recordUpdated) ? recordUpdated : 0,
              Number.isFinite(recordCreated) ? recordCreated : 0
            )
            found.push({
              sessionId,
              nativeId: extractString(row.native_id),
              agent: provider,
              cwd,
              mtimeMs,
              lastSequence: Math.max(0, Number(row.last_sequence ?? 0))
            })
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
    return { rows, issues }
  } catch (error) {
    issues.push(openCodeDatabaseScanIssue(args.dbPath, error, 'devin'))
    return { rows: [], issues }
  }
}

function slowSnapshotField(maxSnapshotMs: number): { maxSnapshotMs?: number } {
  return maxSnapshotMs >= JOURNAL_READ_SNAPSHOT_SLOW_MS ? { maxSnapshotMs } : {}
}

export function handleTopoJournalSqliteRequest(
  request: TopoJournalSqliteRequest
): TopoJournalSqliteResponse {
  let maxSnapshotMs = 0
  const onSnapshot = (durationMs: number): void => {
    if (durationMs > maxSnapshotMs) {
      maxSnapshotMs = durationMs
    }
  }
  try {
    switch (request.kind) {
      case 'topoJournalDiscover': {
        const value = readTopoJournalDiscoveryRows({
          dbPath: request.dbPath,
          folderWorkspacePathsById: request.folderWorkspacePathsById,
          onSnapshot
        })
        return {
          id: request.id,
          ok: true,
          kind: 'topoJournalDiscover',
          value,
          ...slowSnapshotField(maxSnapshotMs)
        }
      }
      case 'topoJournalParse': {
        const value = parseTopoJournalSqliteSession({
          dbPath: request.dbPath,
          topoSessionId: request.topoSessionId,
          platform: request.platform,
          fullFirstUserPrompt: request.fullFirstUserPrompt,
          folderWorkspacePathsById: request.folderWorkspacePathsById,
          onSnapshot
        })
        return {
          id: request.id,
          ok: true,
          kind: 'topoJournalParse',
          value,
          ...slowSnapshotField(maxSnapshotMs)
        }
      }
      case 'topoJournalCapture': {
        const value = captureTopoJournalSqliteSession({
          dbPath: request.dbPath,
          topoSessionId: request.topoSessionId,
          platform: request.platform,
          folderWorkspacePathsById: request.folderWorkspacePathsById,
          resume: request.resume,
          onSnapshot
        })
        return {
          id: request.id,
          ok: true,
          kind: 'topoJournalCapture',
          value,
          ...slowSnapshotField(maxSnapshotMs)
        }
      }
    }
  } catch (err) {
    return {
      id: request.id,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
      ...slowSnapshotField(maxSnapshotMs)
    }
  }
}
