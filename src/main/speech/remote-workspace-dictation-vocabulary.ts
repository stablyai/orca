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
  isSensitiveOrExcludedPath
} from '#shared/speech/dictation/dictation-symbol-extractor'
import {
  DICTATION_VOCABULARY_SCHEMA_VERSION,
  type DictationVocabularyEntry,
  type DictationVocabularySnapshot,
  type DictationWorkspaceSymbolsResult,
  type WorkspaceSymbolCandidate
} from '#shared/speech/dictation/dictation-vocabulary-types'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'

const MAX_REMOTE_OPEN_RELATIVE_PATHS = 20
const MAX_REMOTE_CANDIDATES = 400
const DEFAULT_REMOTE_RPC_TIMEOUT_MS = 2_000
const SCORE_CONVERSATION_TERM = 50
const MAX_COUNT_BONUS = 20

type RemoteRuntimeCallFn = (args: {
  environmentId: string
  method: 'speech.dictation.workspaceSymbols' | 'speech.dictation.vocabulary'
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

function toWorktreeIdSelector(worktreeId: string): string {
  return worktreeId.startsWith('id:') ? worktreeId : `id:${worktreeId}`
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

function raceWithAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T | null> {
  if (signal.aborted) {
    return Promise.resolve(null)
  }
  return new Promise<T | null>((resolve) => {
    const onAbort = (): void => resolve(null)
    signal.addEventListener('abort', onAbort, { once: true })
    promise
      .then((value) => {
        signal.removeEventListener('abort', onAbort)
        resolve(signal.aborted ? null : value)
      })
      .catch(() => {
        signal.removeEventListener('abort', onAbort)
        resolve(null)
      })
  })
}

function parseRemoteWorkspaceSymbolsResult(
  result: unknown
): DictationWorkspaceSymbolsResult | null {
  if (!result || typeof result !== 'object') {
    return null
  }
  if (
    !('candidates' in result) ||
    !Array.isArray(result.candidates) ||
    !('completed' in result) ||
    typeof result.completed !== 'boolean'
  ) {
    return null
  }
  const candidates: WorkspaceSymbolCandidate[] = []
  for (const item of result.candidates) {
    if (candidates.length >= MAX_REMOTE_CANDIDATES) {
      break
    }
    if (!item || typeof item !== 'object') {
      continue
    }
    const term = 'term' in item && typeof item.term === 'string' ? item.term.trim() : ''
    const score =
      'score' in item && typeof item.score === 'number' && Number.isFinite(item.score)
        ? item.score
        : null
    if (term && score !== null) {
      candidates.push({ term, score })
    }
  }
  return { candidates, completed: result.completed }
}

function parseVocabularyEntry(raw: unknown): DictationVocabularyEntry | null {
  if (!raw || typeof raw !== 'object') {
    return null
  }
  const term = 'term' in raw && typeof raw.term === 'string' ? raw.term : null
  const source =
    'source' in raw && (raw.source === 'manual' || raw.source === 'workspace') ? raw.source : null
  const aliases =
    'aliases' in raw && Array.isArray(raw.aliases)
      ? raw.aliases.filter((alias): alias is string => typeof alias === 'string')
      : null
  if (!term || !source || !aliases) {
    return null
  }
  return { term, aliases, source }
}

function parseExternalVocabularySnapshot(result: unknown): DictationVocabularySnapshot | null {
  if (!result || typeof result !== 'object') {
    return null
  }
  if (
    !('schemaVersion' in result) ||
    result.schemaVersion !== DICTATION_VOCABULARY_SCHEMA_VERSION ||
    !('shared' in result) ||
    typeof result.shared !== 'boolean' ||
    !('revision' in result) ||
    typeof result.revision !== 'string' ||
    !('generatedAt' in result) ||
    typeof result.generatedAt !== 'string' ||
    !('expiresAt' in result) ||
    typeof result.expiresAt !== 'string' ||
    !('entries' in result) ||
    !Array.isArray(result.entries)
  ) {
    return null
  }
  const worktreeId =
    'worktreeId' in result && (typeof result.worktreeId === 'string' || result.worktreeId === null)
      ? result.worktreeId
      : null
  const repoId =
    'repoId' in result && (typeof result.repoId === 'string' || result.repoId === null)
      ? result.repoId
      : null
  const entries: DictationVocabularyEntry[] = []
  for (const item of result.entries) {
    const parsed = parseVocabularyEntry(item)
    if (parsed) {
      entries.push(parsed)
    }
  }
  return {
    schemaVersion: DICTATION_VOCABULARY_SCHEMA_VERSION,
    worktreeId,
    repoId,
    revision: result.revision,
    generatedAt: result.generatedAt,
    expiresAt: result.expiresAt,
    shared: result.shared,
    entries: result.shared ? entries : []
  }
}

function mergeScores(
  ownerCandidates: readonly WorkspaceSymbolCandidate[],
  conversationTexts?: readonly string[]
): WorkspaceSymbolCandidate[] {
  const scores = new Map<string, number>()
  for (const candidate of ownerCandidates) {
    const previous = scores.get(candidate.term) ?? 0
    scores.set(candidate.term, Math.max(previous, candidate.score))
  }
  if (conversationTexts && conversationTexts.length > 0) {
    addWeightedIdentifiers(
      scores,
      extractConversationIdentifiers(conversationTexts),
      SCORE_CONVERSATION_TERM
    )
  }
  return [...scores.entries()]
    .map(([term, score]) => ({ term, score }))
    .sort(
      (left, right) =>
        right.score - left.score || (left.term < right.term ? -1 : left.term > right.term ? 1 : 0)
    )
}

/**
 * Resolves workspace symbol candidates ON the owning remote execution host (`runtime:<envId>` or
 * managed `ssh:<targetId>`) via `speech.dictation.workspaceSymbols`.
 * Never reads the local desktop filesystem and never uses raw `files.read` symlink paths.
 * Reports `completed: false` on abort, timeout, or transport failure so callers never cache it.
 */
export async function scanRemoteWorkspaceSymbols(
  input: RemoteWorkspaceScanInput
): Promise<DictationWorkspaceSymbolsResult> {
  const resolveEnvId = input.deps?.resolveEnvironmentIdForHost ?? defaultResolveEnvironmentIdForHost
  const callRemoteRuntime = input.deps?.callRemoteRuntime
  const timeoutMs =
    input.timeoutMs && input.timeoutMs > 0 ? input.timeoutMs : DEFAULT_REMOTE_RPC_TIMEOUT_MS
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  timer.unref?.()

  try {
    const fallbackCandidates = mergeScores([], input.conversationTexts)
    if (!callRemoteRuntime) {
      return { candidates: fallbackCandidates, completed: false }
    }
    const environmentId = await raceWithAbort(
      resolveEnvId(input.executionHostId),
      controller.signal
    )
    if (!environmentId || controller.signal.aborted) {
      return { candidates: fallbackCandidates, completed: false }
    }

    const openFileRelativePaths: string[] = []
    for (const rawPath of input.openFileRelativePaths ?? []) {
      if (openFileRelativePaths.length >= MAX_REMOTE_OPEN_RELATIVE_PATHS) {
        break
      }
      const clean = sanitizeRelativePath(rawPath)
      if (clean && !openFileRelativePaths.includes(clean)) {
        openFileRelativePaths.push(clean)
      }
    }

    const response = await raceWithAbort(
      callRemoteRuntime({
        environmentId,
        method: 'speech.dictation.workspaceSymbols',
        params: {
          worktree: toWorktreeIdSelector(input.worktreeId),
          ...(openFileRelativePaths.length > 0 ? { openFileRelativePaths } : {})
        },
        timeoutMs,
        signal: controller.signal
      }),
      controller.signal
    )
    if (!response?.ok || controller.signal.aborted) {
      return { candidates: fallbackCandidates, completed: false }
    }
    const parsed = parseRemoteWorkspaceSymbolsResult(response.result)
    if (!parsed || !parsed.completed) {
      return { candidates: fallbackCandidates, completed: false }
    }
    return {
      candidates: mergeScores(parsed.candidates, input.conversationTexts),
      completed: true
    }
  } catch {
    return { candidates: mergeScores([], input.conversationTexts), completed: false }
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Fetches an external-sharing vocabulary snapshot authoritatively from the owning remote host via
 * `speech.dictation.vocabulary`, so the owning host itself enforces `dictationVocabularySharing`
 * and scans its own worktree with race-safe containment (closing CWE-863 and CWE-22).
 */
export async function fetchRemoteExternalDictationVocabulary(args: {
  executionHostId: ExecutionHostId
  worktreeId: string
  limit?: number
  timeoutMs?: number
  deps?: RemoteWorkspaceVocabularyDeps
}): Promise<DictationVocabularySnapshot | null> {
  const resolveEnvId = args.deps?.resolveEnvironmentIdForHost ?? defaultResolveEnvironmentIdForHost
  const callRemoteRuntime = args.deps?.callRemoteRuntime
  if (!callRemoteRuntime) {
    return null
  }
  const timeoutMs =
    args.timeoutMs && args.timeoutMs > 0 ? args.timeoutMs : DEFAULT_REMOTE_RPC_TIMEOUT_MS
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  timer.unref?.()

  try {
    const environmentId = await raceWithAbort(resolveEnvId(args.executionHostId), controller.signal)
    if (!environmentId || controller.signal.aborted) {
      return null
    }
    const response = await raceWithAbort(
      callRemoteRuntime({
        environmentId,
        method: 'speech.dictation.vocabulary',
        params: {
          worktree: toWorktreeIdSelector(args.worktreeId),
          ...(args.limit !== undefined ? { limit: args.limit } : {})
        },
        timeoutMs,
        signal: controller.signal
      }),
      controller.signal
    )
    if (!response?.ok || controller.signal.aborted) {
      return null
    }
    return parseExternalVocabularySnapshot(response.result)
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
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
