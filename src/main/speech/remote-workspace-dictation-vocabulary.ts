import { createHash } from 'node:crypto'
import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import {
  parseExecutionHostId,
  parseRoutableExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { normalizeRuntimePathForComparison } from '#shared/file-access/cross-platform-path'
import { getOrcadSshDeployment } from '#shared/remote-runtime/host-catalog/runtime-environments'
import { listEnvironments } from '#shared/remote-runtime/host-store/runtime-environment-store'
import type { RuntimeRpcResponse } from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import {
  extractConversationIdentifiers,
  extractWorkspaceIdentifiers,
  isExcludedDirectoryName,
  isSensitiveOrExcludedPath
} from '#shared/speech/dictation/dictation-symbol-extractor'
import type { WorkspaceSymbolCandidate } from '#shared/speech/dictation/dictation-vocabulary-types'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'

const MAX_REMOTE_FILES = 12
const MAX_REMOTE_OPEN_FILES = 8
const MAX_REMOTE_OPEN_RELATIVE_PATHS = 20
const MAX_REMOTE_BYTES_PER_FILE = 64 * 1024
const REMOTE_READ_CONCURRENCY = 4
const DEFAULT_REMOTE_RPC_TIMEOUT_MS = 2_000
const BINARY_PROBE_BYTES = 8 * 1024

const SCORE_ACTIVE_OPEN_FILE = 100
const SCORE_OPEN_FILE = 60
const SCORE_CONVERSATION_TERM = 50
const SCORE_REMOTE_DISCOVERED_FILE = 25
const MAX_COUNT_BONUS = 20

type RemoteRuntimeCallFn = (args: {
  environmentId: string
  method: 'files.read' | 'files.readDir'
  params: Record<string, unknown>
  timeoutMs: number
  signal?: AbortSignal
}) => Promise<RuntimeRpcResponse<unknown>>

export type RemoteWorkspaceVocabularyDeps = {
  resolveEnvironmentIdForHost?: (executionHostId: ExecutionHostId) => Promise<string | null>
  callRemoteRuntime?: RemoteRuntimeCallFn
}

type RemoteWorkspaceScanInput = {
  executionHostId: ExecutionHostId
  worktreeId: string
  openFileRelativePaths?: readonly string[]
  conversationTexts?: readonly string[]
  timeoutMs?: number
  deps?: RemoteWorkspaceVocabularyDeps
}

type RemoteDirEntryLike = {
  name: string
  isDirectory: boolean
  isSymlink: boolean
}

function addWeightedIdentifiers(
  scores: Map<string, number>,
  counts: ReadonlyMap<string, number>,
  baseScore: number
): void {
  for (const [term, count] of counts) {
    const increment = baseScore + Math.min(count, MAX_COUNT_BONUS)
    const previous = scores.get(term) ?? 0
    scores.set(
      term,
      previous === 0 ? increment : Math.max(previous, increment) + Math.min(count, 5)
    )
  }
}

function sanitizeRelativePath(raw: string): string | null {
  const normalized = raw.replace(/\\/g, '/').replace(/^\/+/, '').trim()
  if (!normalized || normalized.includes('\0')) {
    return null
  }
  const parts = normalized.split('/')
  if (parts.some((part) => !part || part === '.' || part === '..')) {
    return null
  }
  return isSensitiveOrExcludedPath(normalized) ? null : normalized
}

function parseRemoteDirEntries(result: unknown): RemoteDirEntryLike[] {
  const rawList = Array.isArray(result)
    ? result
    : result && typeof result === 'object' && 'entries' in result && Array.isArray(result.entries)
      ? result.entries
      : []
  const entries: RemoteDirEntryLike[] = []
  for (const item of rawList) {
    if (!item || typeof item !== 'object') {
      continue
    }
    const name = 'name' in item && typeof item.name === 'string' ? item.name : null
    if (!name) {
      continue
    }
    const isDirectory = 'isDirectory' in item && item.isDirectory === true
    const isSymlink = 'isSymlink' in item && item.isSymlink === true
    entries.push({ name, isDirectory, isSymlink })
  }
  return entries
}

function parseRemoteTextContent(result: unknown): string | null {
  if (!result || typeof result !== 'object') {
    return null
  }
  if ('isBinary' in result && result.isBinary === true) {
    return null
  }
  if (!('content' in result) || typeof result.content !== 'string') {
    return null
  }
  const bounded = result.content.slice(0, MAX_REMOTE_BYTES_PER_FILE)
  if (bounded.slice(0, BINARY_PROBE_BYTES).includes('\0')) {
    return null
  }
  return bounded
}

async function defaultResolveEnvironmentIdForHost(
  executionHostId: ExecutionHostId
): Promise<string | null> {
  const parsed = parseRoutableExecutionHostId(executionHostId)
  if (!parsed) {
    return null
  }
  if (parsed.kind === 'runtime') {
    return parsed.environmentId
  }
  if (parsed.kind === 'ssh') {
    try {
      const userDataPath = getAppEnvironment().getPath('userData')
      const environments = await listEnvironments(userDataPath)
      const managed = environments.find(
        (env) => getOrcadSshDeployment(env)?.sshTargetId === parsed.targetId
      )
      return managed?.id ?? null
    } catch {
      return null
    }
  }
  return null
}

async function discoverRemoteRelativeFiles(args: {
  environmentId: string
  worktreeId: string
  alreadySelected: ReadonlySet<string>
  budget: number
  timeoutMs: number
  signal: AbortSignal
  callRemoteRuntime: RemoteRuntimeCallFn
}): Promise<string[]> {
  if (args.budget <= 0 || args.signal.aborted) {
    return []
  }
  const discovered: string[] = []
  const inspectDir = async (dirRel: string, depth: number): Promise<void> => {
    if (discovered.length >= args.budget || args.signal.aborted) {
      return
    }
    const response = await args
      .callRemoteRuntime({
        environmentId: args.environmentId,
        method: 'files.readDir',
        params: {
          worktree: args.worktreeId,
          relativePath: dirRel,
          followSymlinks: false
        },
        timeoutMs: args.timeoutMs,
        signal: args.signal
      })
      .catch(() => null)
    if (!response?.ok) {
      return
    }
    const entries = parseRemoteDirEntries(response.result)
    const childDirs: string[] = []
    for (const entry of entries) {
      if (discovered.length >= args.budget) {
        break
      }
      if (entry.isSymlink) {
        continue
      }
      const nextRel = dirRel ? `${dirRel}/${entry.name}` : entry.name
      if (entry.isDirectory) {
        if (depth < 1 && !isExcludedDirectoryName(entry.name)) {
          childDirs.push(nextRel)
        }
        continue
      }
      const cleanRel = sanitizeRelativePath(nextRel)
      if (!cleanRel || args.alreadySelected.has(cleanRel) || discovered.includes(cleanRel)) {
        continue
      }
      discovered.push(cleanRel)
    }
    if (depth < 1) {
      // Prioritize common source roots first while bounding remote round trips.
      const orderedDirs = childDirs.sort((left, right) => {
        const leftSrc = left === 'src' || left === 'lib' || left === 'app' ? 0 : 1
        const rightSrc = right === 'src' || right === 'lib' || right === 'app' ? 0 : 1
        return leftSrc - rightSrc || (left < right ? -1 : left > right ? 1 : 0)
      })
      for (const childDir of orderedDirs.slice(0, 2)) {
        if (discovered.length >= args.budget || args.signal.aborted) {
          break
        }
        await inspectDir(childDir, depth + 1)
      }
    }
  }
  await inspectDir('', 0)
  return discovered
}

/**
 * Resolves workspace file symbols ON the owning remote execution host (`runtime:<envId>` or
 * managed `ssh:<targetId>`) via bounded read-only RPCs (`files.read` / `files.readDir`).
 * Never reads the local desktop filesystem.
 */
export async function scanRemoteWorkspaceSymbols(
  input: RemoteWorkspaceScanInput
): Promise<WorkspaceSymbolCandidate[]> {
  const resolveEnvId = input.deps?.resolveEnvironmentIdForHost ?? defaultResolveEnvironmentIdForHost
  const callRemoteRuntime = input.deps?.callRemoteRuntime
  const timeoutMs =
    input.timeoutMs && input.timeoutMs > 0 ? input.timeoutMs : DEFAULT_REMOTE_RPC_TIMEOUT_MS
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  timer.unref?.()

  try {
    const scores = new Map<string, number>()
    if (input.conversationTexts && input.conversationTexts.length > 0) {
      addWeightedIdentifiers(
        scores,
        extractConversationIdentifiers(input.conversationTexts),
        SCORE_CONVERSATION_TERM
      )
    }

    if (!callRemoteRuntime) {
      return sortCandidates(scores)
    }
    const environmentId = await resolveEnvId(input.executionHostId)
    if (!environmentId || controller.signal.aborted) {
      return sortCandidates(scores)
    }

    const targets: { relativePath: string; score: number }[] = []
    const seen = new Set<string>()
    for (let index = 0; index < (input.openFileRelativePaths?.length ?? 0); index += 1) {
      if (targets.length >= MAX_REMOTE_OPEN_FILES) {
        break
      }
      const clean = sanitizeRelativePath(input.openFileRelativePaths![index]!)
      if (!clean || seen.has(clean)) {
        continue
      }
      seen.add(clean)
      targets.push({
        relativePath: clean,
        score: index === 0 ? SCORE_ACTIVE_OPEN_FILE : SCORE_OPEN_FILE
      })
    }

    const remainingBudget = MAX_REMOTE_FILES - targets.length
    if (remainingBudget > 0 && targets.length < MAX_REMOTE_OPEN_FILES) {
      const discovered = await discoverRemoteRelativeFiles({
        environmentId,
        worktreeId: input.worktreeId,
        alreadySelected: seen,
        budget: remainingBudget,
        timeoutMs,
        signal: controller.signal,
        callRemoteRuntime
      })
      for (const relativePath of discovered) {
        targets.push({ relativePath, score: SCORE_REMOTE_DISCOVERED_FILE })
      }
    }

    for (let offset = 0; offset < targets.length; offset += REMOTE_READ_CONCURRENCY) {
      if (controller.signal.aborted) {
        break
      }
      const batch = targets.slice(offset, offset + REMOTE_READ_CONCURRENCY)
      const contents = await Promise.all(
        batch.map(async (target) => {
          const response = await callRemoteRuntime({
            environmentId,
            method: 'files.read',
            params: { worktree: input.worktreeId, relativePath: target.relativePath },
            timeoutMs,
            signal: controller.signal
          }).catch(() => null)
          return {
            score: target.score,
            content: response?.ok ? parseRemoteTextContent(response.result) : null
          }
        })
      )
      for (const item of contents) {
        if (item.content) {
          addWeightedIdentifiers(scores, extractWorkspaceIdentifiers(item.content), item.score)
        }
      }
    }

    return sortCandidates(scores)
  } catch {
    return []
  } finally {
    clearTimeout(timer)
  }
}

function sortCandidates(scores: ReadonlyMap<string, number>): WorkspaceSymbolCandidate[] {
  return [...scores.entries()]
    .map(([term, score]) => ({ term, score }))
    .sort(
      (left, right) =>
        right.score - left.score || (left.term < right.term ? -1 : left.term > right.term ? 1 : 0)
    )
}

/** Collects worktree-relative paths matching `executionHostId`, prioritizing active/context files. */
export function collectRemoteOpenRelativePaths(
  executionHostId: ExecutionHostId,
  session: WorkspaceSessionState | null | undefined,
  worktreeId: string,
  contextPaths?: readonly string[]
): string[] {
  const parsedHost = parseExecutionHostId(executionHostId)
  const result: string[] = []
  const pushUnique = (value: string | undefined): void => {
    if (!value || result.length >= MAX_REMOTE_OPEN_RELATIVE_PATHS) {
      return
    }
    const clean = sanitizeRelativePath(value)
    if (clean && !result.includes(clean)) {
      result.push(clean)
    }
  }
  for (const path of contextPaths ?? []) {
    pushUnique(path)
  }
  const sessionFiles = session?.openFilesByWorktree?.[worktreeId] ?? []
  const activeFileId = session?.activeFileIdByWorktree?.[worktreeId] ?? null
  const activeNorm = activeFileId !== null ? normalizeRuntimePathForComparison(activeFileId) : null
  const matching = sessionFiles.filter((file) => {
    if (parsedHost?.kind === 'runtime') {
      return (
        !file.externalSshTargetId &&
        (!file.runtimeEnvironmentId || file.runtimeEnvironmentId === parsedHost.environmentId)
      )
    }
    if (parsedHost?.kind === 'ssh') {
      return (
        !file.runtimeEnvironmentId &&
        (!file.externalSshTargetId || file.externalSshTargetId === parsedHost.targetId)
      )
    }
    return false
  })
  const activeFiles = matching.filter(
    (file) => activeNorm !== null && normalizeRuntimePathForComparison(file.filePath) === activeNorm
  )
  for (const file of [...activeFiles, ...matching]) {
    pushUnique(file.relativePath)
  }
  return result
}

export function makeRemoteScanCacheKey(
  executionHostId: ExecutionHostId,
  worktreeId: string,
  openFileRelativePaths: readonly string[],
  conversationTexts: readonly string[]
): string {
  const hasher = createHash('sha256')
  hasher.update('remote:')
  hasher.update(executionHostId)
  hasher.update('\0')
  hasher.update(worktreeId)
  for (const relPath of openFileRelativePaths) {
    hasher.update('\0rf:')
    hasher.update(relPath)
  }
  for (const text of conversationTexts) {
    hasher.update('\0c:')
    hasher.update(text)
  }
  return hasher.digest('hex').slice(0, 24)
}
