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
  // Streamed paths are matched in place so a huge history adds no copied names; stems index by hash.
  streamedPaths: string[]
  streamedStems: Map<number, number | number[]>
}

function nativeSearchableCoverage(
  nativeDiscoveries: readonly SessionFileDiscovery[],
  limitPerAgent: number,
  streamedPaths: ReadonlyMap<AiVaultAgent, readonly string[]> = new Map()
): {
  indexByAgent: Map<AiVaultAgent, NativePathIndex>
  exhaustiveByAgent: Map<AiVaultAgent, boolean>
} {
  const indexByAgent = new Map<AiVaultAgent, NativePathIndex>()
  const exhaustiveByAgent = new Map<AiVaultAgent, boolean>()
  const unlimited = !Number.isFinite(limitPerAgent)
  const indexFor = (agent: AiVaultAgent): NativePathIndex => {
    let index = indexByAgent.get(agent)
    if (!index) {
      index = {
        hashIds: new Set(),
        segments: new Set(),
        basenames: [],
        streamedPaths: [],
        streamedStems: new Map()
      }
      indexByAgent.set(agent, index)
    }
    return index
  }
  for (const discovery of nativeDiscoveries) {
    const index = indexFor(discovery.agent)
    for (const file of [...discovery.files, ...(discovery.scopeFiles ?? [])]) {
      // Cursor ACP store.db rows have no searchable text; Orca's journal supplies it.
      if (discovery.agent === 'cursor' && isCursorAcpSessionStorePath(file.path)) {
        continue
      }
      addNativePath(index, file.path)
    }
    const exhausted =
      unlimited || (discovery.files.length < limitPerAgent && !discovery.scopeFiles?.length)
    exhaustiveByAgent.set(
      discovery.agent,
      (exhaustiveByAgent.get(discovery.agent) ?? true) && exhausted
    )
  }
  for (const [agent, paths] of streamedPaths) {
    const index = indexFor(agent)
    for (const path of paths) {
      addStreamedNativePath(index, path)
    }
  }
  return { indexByAgent, exhaustiveByAgent }
}

function addNativePath(index: NativePathIndex, path: string): void {
  const hashAt = path.lastIndexOf('#')
  if (hashAt !== -1 && hashAt < path.length - 1) {
    index.hashIds.add(path.slice(hashAt + 1))
    return
  }
  const name = basename(path)
  index.basenames.push(name)
  const dotAt = name.lastIndexOf('.')
  index.segments.add(dotAt > 0 ? name.slice(0, dotAt) : name)
  for (const segment of path.split(/[\\/]/)) {
    if (segment) {
      index.segments.add(segment)
    }
  }
}

// A file-name segment or stem match is also a basename substring match, so only folders need segments.
function addStreamedNativePath(index: NativePathIndex, path: string): void {
  const hashAt = path.lastIndexOf('#')
  if (hashAt !== -1 && hashAt < path.length - 1) {
    index.hashIds.add(path.slice(hashAt + 1))
    return
  }
  const at = index.streamedPaths.push(path) - 1
  const [start, end] = stemRange(path)
  const stem = stemHash(path, start, end)
  const known = index.streamedStems.get(stem)
  if (typeof known === 'object') {
    known.push(at)
  } else {
    index.streamedStems.set(stem, known === undefined ? at : [known, at])
  }
  const folders = path.slice(0, start).split(/[\\/]/)
  for (const segment of folders) {
    if (segment) {
      index.segments.add(segment)
    }
  }
}

function stemRange(path: string): [number, number] {
  const start = basenameStart(path)
  const dotAt = path.lastIndexOf('.')
  return [start, dotAt > start ? dotAt : path.length]
}

function stemHash(value: string, start: number, end: number): number {
  let hash = 0x811c9dc5
  for (let index = start; index < end; index++) {
    hash = Math.imul(hash ^ value.charCodeAt(index), 0x01000193)
  }
  return hash & 0x3fffffff
}

function streamedStemMatches(index: NativePathIndex, nativeId: string): boolean {
  const known = index.streamedStems.get(stemHash(nativeId, 0, nativeId.length))
  return (typeof known === 'number' ? [known] : (known ?? [])).some((at) => {
    const path = index.streamedPaths[at]
    const [start, end] = stemRange(path)
    return end - start === nativeId.length && path.startsWith(nativeId, start)
  })
}

function basenameStart(path: string): number {
  const posix = path.lastIndexOf('/')
  return Math.max(posix, process.platform === 'win32' ? path.lastIndexOf('\\') : -1) + 1
}

function nativePathsCoverSession(
  index: NativePathIndex | undefined,
  nativeId: string | null
): boolean {
  if (!index || !nativeId) {
    return false
  }
  if (
    index.hashIds.has(nativeId) ||
    index.segments.has(nativeId) ||
    streamedStemMatches(index, nativeId)
  ) {
    return true
  }
  return (
    index.basenames.some((name) => name.includes(nativeId)) ||
    index.streamedPaths.some((path) => path.includes(nativeId, basenameStart(path)))
  )
}

export type PreparedOrcaJournalDiscovery =
  | {
      status: 'ready'
      dbPath: string
      rootDir: string
      rows: OrcaJournalDiscoveryRow[]
      dbIssues: AiVaultScanIssue[]
    }
  | {
      status: 'access-failed'
      dbPath: string
      rootDir: string
      issue: AiVaultScanIssue
    }

/** Read local journal metadata once so native slot discovery and journal filtering share it. */
export async function prepareOrcaJournalDiscovery(
  options: AiVaultScanOptions
): Promise<PreparedOrcaJournalDiscovery | null> {
  const dbPath = options.orcaJournalDbPath
  if (!dbPath) {
    return null
  }
  const rootDir = dirname(dbPath)
  try {
    await access(dbPath, constants.R_OK)
  } catch (error) {
    throwIfAiVaultScanCancelled(options.signal)
    if (!isMissingTranscriptPathError(error)) {
      return {
        status: 'access-failed',
        dbPath,
        rootDir,
        issue: {
          agent: 'devin',
          kind: 'scope',
          path: dbPath,
          ...scanIssueTextFromError(error)
        }
      }
    }
    return null
  }
  const dbIssues: AiVaultScanIssue[] = []
  const rows = await discoverOrcaJournalRowsViaWorker({
    dbPath,
    folderWorkspacePathsById: options.folderWorkspacePathsById,
    issues: dbIssues,
    signal: options.signal
  })
  return { status: 'ready', dbPath, rootDir, rows, dbIssues }
}

/** Discover local journal-backed chats lacking a searchable native transcript, without reading bodies. */
export async function orcaJournalDiscoveries(
  options: AiVaultScanOptions,
  limitPerAgent: number,
  issues: AiVaultScanIssue[],
  nativeDiscoveries: readonly SessionFileDiscovery[],
  // Files an Unlimited scan streamed out of discovery instead of listing.
  streamedPaths?: ReadonlyMap<AiVaultAgent, readonly string[]>,
  prepared?: PreparedOrcaJournalDiscovery | null
): Promise<SessionFileDiscovery[]> {
  const resolved = prepared === undefined ? await prepareOrcaJournalDiscovery(options) : prepared
  if (!resolved) {
    return []
  }
  const { dbPath, rootDir } = resolved
  const sqliteContainer = { path: dbPath, fullyEnumerated: false }
  if (resolved.status === 'access-failed') {
    recordSessionScanIssue(issues, resolved.issue)
    return [{ agent: 'devin', rootDir, orcaJournal: true, sqliteContainer, files: [] }]
  }
  const { indexByAgent, exhaustiveByAgent } = nativeSearchableCoverage(
    nativeDiscoveries,
    limitPerAgent,
    streamedPaths
  )
  const scoped = (options.scopePaths?.length ?? 0) > 0
  const inScope = scoped ? createAiVaultScopeCwdMatcher(options.scopePaths ?? []) : null
  const scopeOnly = scopeOnlyScan(options)
  const { rows: rawRows, dbIssues } = resolved
  for (const issue of dbIssues) {
    recordSessionScanIssue(issues, issue)
  }
  const limited = Number.isFinite(limitPerAgent)
  sqliteContainer.fullyEnumerated =
    !scopeOnly && !limited && dbIssues.every((issue) => issue.kind === 'notice')
  // Per-chat slots write outside the brain roots but pre-slot chats wrote inside them, so a capped
  // walk proves nothing: only chats missing from every brain root are journal-only.
  const antigravityConversationIdSets = nativeDiscoveries.flatMap((discovery) =>
    discovery.antigravityConversationIds ? [discovery.antigravityConversationIds] : []
  )
  const rows = rawRows.filter((row) => {
    const matchesScope = inScope ? inScope(row.cwd, dbPath) : false
    if (scopeOnly && !matchesScope) {
      return false
    }
    const primary = JOURNAL_PRIMARY_AGENTS.has(row.agent)
    const exhausted = exhaustiveByAgent.get(row.agent) ?? true
    const cappedNativeId = !primary && !exhausted && !matchesScope ? row.nativeId : null
    if (
      cappedNativeId &&
      (row.agent !== 'antigravity' ||
        antigravityConversationIdSets.some((ids) => ids.has(cappedNativeId)))
    ) {
      return false
    }
    // A moved chat's native transcript sits under its old folder, outside this scope.
    if (scoped && matchesScope && row.moved) {
      return true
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
    revision: row.lastSequence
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
