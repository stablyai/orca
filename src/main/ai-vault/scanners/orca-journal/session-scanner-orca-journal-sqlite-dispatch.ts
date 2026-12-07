import { existsSync } from 'node:fs'
import {
  isAiVaultAgent,
  type AiVaultScanIssue
} from '../../../../shared/ai-vault/contracts/ai-vault-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { extractString } from '../../../../shared/text/trimmed-string'
import { tableExists } from '../../../opencode-usage/schema-helpers'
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
  captureOrcaJournalSqliteSession,
  parseOrcaJournalSqliteSession
} from './session-scanner-orca-journal-sqlite-read'

const FORGOTTEN_CHAT_PREFIX = 'journal.forgotten-chat:'

export function readOrcaJournalDiscoveryRows(args: {
  dbPath: string
  folderWorkspacePathsById?: Readonly<Record<string, string>>
}): OrcaJournalDiscoverValue {
  if (!existsSync(args.dbPath)) {
    return { rows: [], issues: [] }
  }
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
          WHERE c.epoch IS NOT NULL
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
        `)
        const found: OrcaJournalDiscoveryRow[] = []
        for (const raw of statement.all()) {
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
          const cwd = resolveOrcaJournalRecordCwd(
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
        return found
      }
    })
    return { rows, issues }
  } catch (error) {
    issues.push(openCodeDatabaseScanIssue(args.dbPath, error, 'devin'))
    return { rows: [], issues }
  }
}

export function handleOrcaJournalSqliteRequest(
  request: OrcaJournalSqliteRequest
): OrcaJournalSqliteResponse {
  try {
    switch (request.kind) {
      case 'orcaJournalDiscover':
        return {
          id: request.id,
          ok: true,
          kind: 'orcaJournalDiscover',
          value: readOrcaJournalDiscoveryRows({
            dbPath: request.dbPath,
            folderWorkspacePathsById: request.folderWorkspacePathsById
          })
        }
      case 'orcaJournalParse':
        return {
          id: request.id,
          ok: true,
          kind: 'orcaJournalParse',
          value: parseOrcaJournalSqliteSession({
            dbPath: request.dbPath,
            orcaSessionId: request.orcaSessionId,
            platform: request.platform,
            fullFirstUserPrompt: request.fullFirstUserPrompt,
            folderWorkspacePathsById: request.folderWorkspacePathsById
          })
        }
      case 'orcaJournalCapture':
        return {
          id: request.id,
          ok: true,
          kind: 'orcaJournalCapture',
          value: captureOrcaJournalSqliteSession({
            dbPath: request.dbPath,
            orcaSessionId: request.orcaSessionId,
            platform: request.platform,
            folderWorkspacePathsById: request.folderWorkspacePathsById
          })
        }
    }
  } catch (err) {
    return { id: request.id, ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}
