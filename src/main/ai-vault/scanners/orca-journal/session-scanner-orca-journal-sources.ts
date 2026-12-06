import { access } from 'node:fs/promises'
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
import { antigravityConversationIdFromTranscriptPath } from '../antigravity/session-scanner-antigravity-paths'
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

async function fileExists(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}

/** Fill scoped ACP transcripts' missing cwd from an unambiguous durable chat, with no second row. */
function withAntigravityScopeCwds(
  discoveries: readonly SessionFileDiscovery[],
  rows: readonly OrcaJournalDiscoveryRow[],
  brainDir: string
): SessionFileDiscovery[] {
  const cwdById = new Map<string, string | null>()
  for (const { agent, nativeId, cwd } of rows) {
    if (agent === 'antigravity' && nativeId) {
      cwdById.set(nativeId, !cwdById.has(nativeId) || cwdById.get(nativeId) === cwd ? cwd : null)
    }
  }
  const withCwd = (file: FileWithMtime): FileWithMtime => {
    const id = antigravityConversationIdFromTranscriptPath(file.path)
    const cwd = id ? cwdById.get(id) : null
    return cwd ? { ...file, antigravityScopeCwd: cwd } : file
  }
  return discoveries.map((discovery) =>
    discovery.agent === 'antigravity' && discovery.rootDir === brainDir
      ? {
          ...discovery,
          files: discovery.files.map(withCwd),
          ...(discovery.scopeFiles ? { scopeFiles: discovery.scopeFiles.map(withCwd) } : {})
        }
      : discovery
  )
}

/** Add local journal-backed chats lacking a searchable native transcript, without reading bodies. */
export async function withOrcaJournalDiscoveries(
  options: AiVaultScanOptions,
  limitPerAgent: number,
  issues: AiVaultScanIssue[],
  nativeDiscoveries: readonly SessionFileDiscovery[]
): Promise<SessionFileDiscovery[]> {
  const dbPath = options.orcaJournalDbPath
  if (!dbPath || !(await fileExists(dbPath))) {
    return [...nativeDiscoveries]
  }
  const { indexByAgent, exhaustiveByAgent } = nativeSearchableCoverage(
    nativeDiscoveries,
    limitPerAgent
  )
  const scoped = (options.scopePaths?.length ?? 0) > 0
  const inScope = scoped ? createAiVaultScopeCwdMatcher(options.scopePaths ?? []) : null
  const scopeOnly = scopeOnlyScan(options)
  const rawRows = await discoverOrcaJournalRowsViaWorker({
    dbPath,
    folderWorkspacePathsById: options.folderWorkspacePathsById,
    issues,
    signal: options.signal
  })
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
  const rootDir = dirname(dbPath)
  const limited = Number.isFinite(limitPerAgent)
  const toFile = (row: OrcaJournalDiscoveryRow): FileWithMtime => ({
    path: buildOrcaJournalSessionPath(dbPath, row.sessionId),
    mtimeMs: row.mtimeMs,
    modifiedAt: new Date(row.mtimeMs).toISOString(),
    sizeBytes: row.lastSequence
  })
  const discoveries =
    scopeOnly && options.antigravityChatBrainDir
      ? withAntigravityScopeCwds(nativeDiscoveries, rawRows, options.antigravityChatBrainDir)
      : [...nativeDiscoveries]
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
