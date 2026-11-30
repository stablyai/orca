import { existsSync } from 'node:fs'
import { basename, dirname } from 'node:path'
import {
  isAiVaultAgent,
  type AiVaultAgent,
  type AiVaultScanIssue
} from '../../../../shared/ai-vault/contracts/ai-vault-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { createAiVaultScopeCwdMatcher } from '../../../../shared/ai-vault/scanning/ai-vault-scope-cwd-match'
import { isCursorAcpSessionStorePath } from '../../../../shared/ai-vault/session-display/cursor-acp-session-path'
import { buildOrcaJournalSessionPath } from '../../../../shared/ai-vault/session-display/orca-journal-session-path'
import { splitWorktreeIdForFilesystem } from '../../../../shared/worktree/id'
import { extractString } from '../../../../shared/text/trimmed-string'
import { tableExists } from '../../../opencode-usage/schema-helpers'
import { asRecord } from '../../parsing/session-record-fields'
import {
  openCodeDatabaseScanIssue,
  readOpenCodeDatabase
} from '../opencode/sqlite/session-scanner-opencode-sqlite-open'
import type {
  AiVaultScanOptions,
  FileWithMtime,
  SessionFileDiscovery
} from '../../session-scanner-types'
import { scopeOnlyScan } from '../../scope/session-scope-cwd'

const FORGOTTEN_CHAT_PREFIX = 'journal.forgotten-chat:'
// Embedded ACP sessions for these providers do not write searchable external transcript files.
const JOURNAL_PRIMARY_AGENTS = new Set<AiVaultAgent>(['devin', 'cursor'])

type JournalDiscoveryRow = {
  sessionId: string
  nativeId: string | null
  agent: AiVaultAgent
  cwd: string | null
  mtimeMs: number
  lastSequence: number
}

export function resolveOrcaJournalRecordCwd(
  launchDirectory: string | null,
  workspaceId: string | null,
  workspaceKind: string | null,
  folderWorkspacePathsById?: Readonly<Record<string, string>>
): string | null {
  if (launchDirectory) {
    return launchDirectory
  }
  if (!workspaceId) {
    return null
  }
  if (workspaceKind === 'folder') {
    return extractString(folderWorkspacePathsById?.[workspaceId])
  }
  return splitWorktreeIdForFilesystem(workspaceId)?.worktreePath ?? null
}

function nativeSearchableCoverage(
  nativeDiscoveries: readonly SessionFileDiscovery[],
  limitPerAgent: number
): { pathsByAgent: Map<AiVaultAgent, string[]>; exhaustiveByAgent: Map<AiVaultAgent, boolean> } {
  const pathsByAgent = new Map<AiVaultAgent, string[]>()
  const exhaustiveByAgent = new Map<AiVaultAgent, boolean>()
  const unlimited = !Number.isFinite(limitPerAgent)
  for (const discovery of nativeDiscoveries) {
    const list = pathsByAgent.get(discovery.agent) ?? []
    for (const file of [...discovery.files, ...(discovery.scopeFiles ?? [])]) {
      // Cursor ACP store.db rows have no searchable text; Orca's journal supplies it.
      if (discovery.agent === 'cursor' && isCursorAcpSessionStorePath(file.path)) {
        continue
      }
      list.push(file.path)
    }
    pathsByAgent.set(discovery.agent, list)
    const exhausted =
      unlimited || (discovery.files.length < limitPerAgent && !discovery.scopeFiles?.length)
    exhaustiveByAgent.set(
      discovery.agent,
      (exhaustiveByAgent.get(discovery.agent) ?? true) && exhausted
    )
  }
  return { pathsByAgent, exhaustiveByAgent }
}

function nativePathsCoverSession(
  paths: readonly string[] | undefined,
  nativeId: string | null
): boolean {
  if (!paths || paths.length === 0 || !nativeId) {
    return false
  }
  const suffix = `#${nativeId}`
  for (const path of paths) {
    if (
      path.endsWith(suffix) ||
      basename(path).includes(nativeId) ||
      path.includes(`/${nativeId}/`) ||
      path.includes(`\\${nativeId}\\`)
    ) {
      return true
    }
  }
  return false
}

/** Discover local journal-backed chats lacking a searchable native transcript, without reading bodies. */
export function orcaJournalDiscoveries(
  options: AiVaultScanOptions,
  limitPerAgent: number,
  issues: AiVaultScanIssue[],
  nativeDiscoveries: readonly SessionFileDiscovery[]
): SessionFileDiscovery[] {
  const dbPath = options.orcaJournalDbPath
  if (!dbPath || !existsSync(dbPath)) {
    return []
  }
  const { pathsByAgent, exhaustiveByAgent } = nativeSearchableCoverage(
    nativeDiscoveries,
    limitPerAgent
  )
  const scoped = (options.scopePaths?.length ?? 0) > 0
  const inScope = scoped ? createAiVaultScopeCwdMatcher(options.scopePaths ?? []) : null
  const scopeOnly = scopeOnlyScan(options)
  let rows: JournalDiscoveryRow[]
  try {
    rows = readOpenCodeDatabase({
      dbPath,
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
            )
        `)
        const found: JournalDiscoveryRow[] = []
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
          const nativeId = extractString(row.native_id)
          const cwd = resolveOrcaJournalRecordCwd(
            extractString(row.launch_directory),
            extractString(row.workspace_id),
            extractString(row.workspace_kind),
            options.folderWorkspacePathsById
          )
          const matchesScope = inScope ? inScope(cwd, dbPath) : false
          if (scopeOnly && !matchesScope) {
            continue
          }
          const primary = JOURNAL_PRIMARY_AGENTS.has(provider)
          const exhausted = exhaustiveByAgent.get(provider) ?? true
          if (!primary && !exhausted && !matchesScope) {
            continue
          }
          if (nativePathsCoverSession(pathsByAgent.get(provider), nativeId)) {
            continue
          }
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
            nativeId,
            agent: provider,
            cwd,
            mtimeMs,
            lastSequence: Math.max(0, Number(row.last_sequence ?? 0))
          })
        }
        return found
      }
    })
  } catch (error) {
    issues.push(openCodeDatabaseScanIssue(dbPath, error, 'devin'))
    return []
  }

  const byAgent = new Map<AiVaultAgent, JournalDiscoveryRow[]>()
  for (const row of rows) {
    const list = byAgent.get(row.agent) ?? []
    list.push(row)
    byAgent.set(row.agent, list)
  }
  const rootDir = dirname(dbPath)
  const limited = Number.isFinite(limitPerAgent)
  const toFile = (row: JournalDiscoveryRow): FileWithMtime => ({
    path: buildOrcaJournalSessionPath(dbPath, row.sessionId),
    mtimeMs: row.mtimeMs,
    modifiedAt: new Date(row.mtimeMs).toISOString(),
    sizeBytes: row.lastSequence
  })
  const discoveries: SessionFileDiscovery[] = []
  for (const [agent, agentRows] of byAgent) {
    agentRows.sort((left, right) => right.mtimeMs - left.mtimeMs)
    const files = (limited ? agentRows.slice(0, limitPerAgent) : agentRows).map(toFile)
    const scopeFiles =
      limited && inScope
        ? agentRows
            .slice(limitPerAgent)
            .filter((row) => inScope(row.cwd, dbPath))
            .map(toFile)
        : undefined
    discoveries.push({
      agent,
      rootDir,
      orcaJournal: true,
      files,
      ...(scopeFiles && scopeFiles.length > 0 ? { scopeFiles } : {})
    })
  }
  return discoveries
}
