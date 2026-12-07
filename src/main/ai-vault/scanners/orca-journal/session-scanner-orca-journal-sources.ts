import { access, constants } from 'node:fs/promises'
import { basename, dirname } from 'node:path'
import type {
  AiVaultAgent,
  AiVaultScanIssue
} from '../../../../shared/ai-vault/contracts/ai-vault-types'
import { createAiVaultScopeCwdMatcher } from '../../../../shared/ai-vault/scanning/ai-vault-scope-cwd-match'
import { isCursorAcpSessionStorePath } from '../../../../shared/ai-vault/session-display/cursor-acp-session-path'
import { buildOrcaJournalSessionPath } from '../../../../shared/ai-vault/session-display/orca-journal-session-path'
import type {
  AiVaultScanOptions,
  FileWithMtime,
  SessionFileDiscovery
} from '../../session-scanner-types'
import { scopeOnlyScan } from '../../scope/session-scope-cwd'
import { isMissingTranscriptPathError } from '../../discovery/session-path-absence'
import { recordSessionScanIssue, scanIssueTextFromError } from '../../parsing/session-scan-issues'
import { throwIfAiVaultScanCancelled } from '../../scan-lifecycle/ai-vault-scan-cancellation'
import type { OrcaJournalDiscoveryRow } from './orca-journal-sqlite-protocol'
import { discoverOrcaJournalRowsViaWorker } from './session-scanner-orca-journal-worker'

// Embedded ACP sessions for these providers do not write searchable external transcript files.
const JOURNAL_PRIMARY_AGENTS = new Set<AiVaultAgent>(['devin', 'cursor'])

type NativePathIndex = {
  hashIds: Set<string>
  segments: Set<string>
  basenames: string[]
}

function nativeSearchableCoverage(
  nativeDiscoveries: readonly SessionFileDiscovery[],
  limitPerAgent: number
): {
  indexByAgent: Map<AiVaultAgent, NativePathIndex>
  exhaustiveByAgent: Map<AiVaultAgent, boolean>
} {
  const indexByAgent = new Map<AiVaultAgent, NativePathIndex>()
  const exhaustiveByAgent = new Map<AiVaultAgent, boolean>()
  const unlimited = !Number.isFinite(limitPerAgent)
  for (const discovery of nativeDiscoveries) {
    const index = indexByAgent.get(discovery.agent) ?? {
      hashIds: new Set<string>(),
      segments: new Set<string>(),
      basenames: []
    }
    for (const file of [...discovery.files, ...(discovery.scopeFiles ?? [])]) {
      // Cursor ACP store.db rows have no searchable text; Orca's journal supplies it.
      if (discovery.agent === 'cursor' && isCursorAcpSessionStorePath(file.path)) {
        continue
      }
      const hashAt = file.path.lastIndexOf('#')
      if (hashAt !== -1 && hashAt < file.path.length - 1) {
        index.hashIds.add(file.path.slice(hashAt + 1))
      } else {
        const name = basename(file.path)
        index.basenames.push(name)
        const dotAt = name.lastIndexOf('.')
        index.segments.add(dotAt > 0 ? name.slice(0, dotAt) : name)
        for (const segment of file.path.split(/[\\/]/)) {
          if (segment) {
            index.segments.add(segment)
          }
        }
      }
    }
    indexByAgent.set(discovery.agent, index)
    const exhausted =
      unlimited || (discovery.files.length < limitPerAgent && !discovery.scopeFiles?.length)
    exhaustiveByAgent.set(
      discovery.agent,
      (exhaustiveByAgent.get(discovery.agent) ?? true) && exhausted
    )
  }
  return { indexByAgent, exhaustiveByAgent }
}

function nativePathsCoverSession(
  index: NativePathIndex | undefined,
  nativeId: string | null
): boolean {
  if (!index || !nativeId) {
    return false
  }
  if (index.hashIds.has(nativeId) || index.segments.has(nativeId)) {
    return true
  }
  return index.basenames.some((name) => name.includes(nativeId))
}

/** Discover local journal-backed chats lacking a searchable native transcript, without reading bodies. */
export async function orcaJournalDiscoveries(
  options: AiVaultScanOptions,
  limitPerAgent: number,
  issues: AiVaultScanIssue[],
  nativeDiscoveries: readonly SessionFileDiscovery[]
): Promise<SessionFileDiscovery[]> {
  const dbPath = options.orcaJournalDbPath
  if (!dbPath) {
    return []
  }
  const rootDir = dirname(dbPath)
  const sqliteContainer = { path: dbPath, fullyEnumerated: false }
  try {
    await access(dbPath, constants.R_OK)
  } catch (error) {
    throwIfAiVaultScanCancelled(options.signal)
    if (!isMissingTranscriptPathError(error)) {
      recordSessionScanIssue(issues, {
        agent: 'devin',
        kind: 'scope',
        path: dbPath,
        ...scanIssueTextFromError(error)
      })
      return [{ agent: 'devin', rootDir, orcaJournal: true, sqliteContainer, files: [] }]
    }
    return []
  }
  const { indexByAgent, exhaustiveByAgent } = nativeSearchableCoverage(
    nativeDiscoveries,
    limitPerAgent
  )
  const scoped = (options.scopePaths?.length ?? 0) > 0
  const inScope = scoped ? createAiVaultScopeCwdMatcher(options.scopePaths ?? []) : null
  const scopeOnly = scopeOnlyScan(options)
  const dbIssues: AiVaultScanIssue[] = []
  const rawRows = await discoverOrcaJournalRowsViaWorker({
    dbPath,
    folderWorkspacePathsById: options.folderWorkspacePathsById,
    issues: dbIssues,
    signal: options.signal
  })
  for (const issue of dbIssues) {
    recordSessionScanIssue(issues, issue)
  }
  const limited = Number.isFinite(limitPerAgent)
  sqliteContainer.fullyEnumerated =
    !scopeOnly && !limited && dbIssues.every((issue) => issue.kind === 'notice')
  const rows = rawRows.filter((row) => {
    const matchesScope = inScope ? inScope(row.cwd, dbPath) : false
    if (scopeOnly && !matchesScope) {
      return false
    }
    const primary = JOURNAL_PRIMARY_AGENTS.has(row.agent)
    const exhausted = exhaustiveByAgent.get(row.agent) ?? true
    if (!primary && !exhausted && !matchesScope && row.nativeId) {
      return false
    }
    return !nativePathsCoverSession(indexByAgent.get(row.agent), row.nativeId)
  })

  const byAgent = new Map<AiVaultAgent, OrcaJournalDiscoveryRow[]>()
  for (const row of rows) {
    const list = byAgent.get(row.agent) ?? []
    list.push(row)
    byAgent.set(row.agent, list)
  }
  const toFile = (row: OrcaJournalDiscoveryRow): FileWithMtime => ({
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
      sqliteContainer,
      files,
      ...(scopeFiles && scopeFiles.length > 0 ? { scopeFiles } : {})
    })
  }
  if (discoveries.length === 0) {
    discoveries.push({ agent: 'devin', rootDir, orcaJournal: true, sqliteContainer, files: [] })
  }
  return discoveries
}
