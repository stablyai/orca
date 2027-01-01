import { createHash } from 'node:crypto'
import {
  getRepoExecutionHostId,
  isRemoteExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { createRepoRowExecutionHostLookup } from '#shared/execution-host/worktree-execution-host-resolution'
import { normalizeRuntimePathForComparison } from '#shared/file-access/cross-platform-path'
import type { Repo } from '#shared/repository/repo-types'
import {
  dictationTermsFor,
  type DictationTerm
} from '#shared/speech/dictation/dictation-dictionary'
import { extractConversationIdentifiers } from '#shared/speech/dictation/dictation-symbol-extractor'
import {
  buildDictationVocabularyEntries,
  mergeDictationTermsWithWorkspaceVocabulary,
  serializeVocabularyForRevision
} from '#shared/speech/dictation/dictation-vocabulary-merge'
import {
  clampDictationVocabularyLimit,
  DEFAULT_DICTATION_VOCABULARY_LIMIT,
  DICTATION_VOCABULARY_SCHEMA_VERSION,
  DICTATION_VOCABULARY_TTL_MS,
  type DictationVocabularyEntry,
  type DictationVocabularySnapshot,
  type WorkspaceSymbolCandidate
} from '#shared/speech/dictation/dictation-vocabulary-types'
import type { DictationContext, VoiceSettings } from '#shared/speech/speech-types'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import { getRepoIdFromWorktreeId, splitWorktreeIdForFilesystem } from '#shared/worktree/id'
import { parseWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import {
  collectRemoteOpenRelativePaths,
  fetchRemoteExternalDictationVocabulary,
  makeRemoteScanCacheKey,
  scanRemoteWorkspaceSymbols,
  type RemoteWorkspaceVocabularyDeps
} from './remote-workspace-dictation-vocabulary'
import {
  scanWorkspaceSymbolsWithStatus,
  type OpenWorkspaceFileInput
} from './workspace-symbol-scanner'

const CACHE_TTL_MS = 15_000
const MAX_CACHE_ENTRIES = 16
const MAX_OPEN_FILES_INPUT = 20
const MAX_DRAFT_CACHE_BYTES = 64 * 1024
const SCORE_CONVERSATION_ONLY_TERM = 50
const DEFAULT_REMOTE_WARM_TIMEOUT_MS = 2_000

type VocabularyFolderWorkspaceView = {
  folderPath: string
  connectionId?: string | null
  executionHostId?: string | null
}

type VocabularyStoreView = {
  getSettings(): { voice?: VoiceSettings }
  getRepo(id: string): Repo | undefined
  getRepos?: () => readonly Repo[]
  getFolderWorkspace?: (id: string) => VocabularyFolderWorkspaceView | undefined
  getWorkspaceSession?: (hostId?: string) => WorkspaceSessionState
}

type CachedWorkspaceScan = {
  expiresAt: number
  candidates: WorkspaceSymbolCandidate[]
}

const scanCache = new Map<string, CachedWorkspaceScan>()
const inFlightScans = new Map<string, Promise<WorkspaceSymbolCandidate[]>>()

export function clearWorkspaceDictationVocabularyCache(): void {
  scanCache.clear()
  inFlightScans.clear()
}

function computeVocabularyRevision(
  scope: { worktreeId: string | null; repoId: string | null; shared: boolean },
  entries: readonly DictationVocabularyEntry[]
): string {
  return createHash('sha256')
    .update(serializeVocabularyForRevision(scope, entries))
    .digest('hex')
    .slice(0, 16)
}

function buildSnapshot({
  worktreeId,
  repoId,
  shared,
  entries,
  now = Date.now()
}: {
  worktreeId: string | null
  repoId: string | null
  shared: boolean
  entries: DictationVocabularyEntry[]
  now?: number
}): DictationVocabularySnapshot {
  const scope = { worktreeId, repoId, shared }
  return {
    schemaVersion: DICTATION_VOCABULARY_SCHEMA_VERSION,
    worktreeId,
    repoId,
    revision: computeVocabularyRevision(scope, entries),
    generatedAt: new Date(now).toISOString(),
    expiresAt: new Date(now + DICTATION_VOCABULARY_TTL_MS).toISOString(),
    shared,
    entries
  }
}

function evictOverflowCacheEntries(): void {
  while (scanCache.size > MAX_CACHE_ENTRIES) {
    const oldestKey = scanCache.keys().next().value
    if (oldestKey === undefined) {
      break
    }
    scanCache.delete(oldestKey)
  }
}

function collectAllSessionOpenFiles(
  session: WorkspaceSessionState | null | undefined,
  worktreeId: string
): OpenWorkspaceFileInput[] {
  const openFiles = session?.openFilesByWorktree?.[worktreeId]
  if (!openFiles || openFiles.length === 0) {
    return []
  }
  const activeFileId = session?.activeFileIdByWorktree?.[worktreeId] ?? null
  const activeNormalized =
    activeFileId !== null ? normalizeRuntimePathForComparison(activeFileId) : null
  const activeEntries: OpenWorkspaceFileInput[] = []
  const otherEntries: OpenWorkspaceFileInput[] = []
  for (const file of openFiles) {
    // Skip remote host-owned persisted files so local scans never ingest remote drafts or wrong local paths.
    if (file.externalSshTargetId || file.runtimeEnvironmentId) {
      continue
    }
    const isActive =
      activeNormalized !== null &&
      normalizeRuntimePathForComparison(file.filePath) === activeNormalized
    const item: OpenWorkspaceFileInput = {
      filePath: file.filePath,
      active: isActive,
      ...(typeof file.dirtyDraftContent === 'string'
        ? { dirtyDraftContent: file.dirtyDraftContent }
        : {})
    }
    if (isActive) {
      activeEntries.push(item)
    } else {
      otherEntries.push(item)
    }
  }
  // Retain the active file before capping open files so it is never dropped when 20+ files are open.
  return [...activeEntries, ...otherEntries]
}

function extractOpenFilesFromSession(
  session: WorkspaceSessionState | null | undefined,
  worktreeId: string
): OpenWorkspaceFileInput[] {
  return collectAllSessionOpenFiles(session, worktreeId).slice(0, MAX_OPEN_FILES_INPUT)
}

function resolveFolderWorkspace(
  store: VocabularyStoreView,
  worktreeId: string
): VocabularyFolderWorkspaceView | undefined {
  const scope = parseWorkspaceKey(worktreeId)
  return scope?.type === 'folder' ? store.getFolderWorkspace?.(scope.folderWorkspaceId) : undefined
}

function resolveWorktreePathFromStore(
  store: VocabularyStoreView,
  worktreeId: string,
  explicitPath?: string
): string | null {
  if (explicitPath?.trim()) {
    return explicitPath
  }
  const scope = parseWorkspaceKey(worktreeId)
  if (scope?.type === 'folder') {
    return store.getFolderWorkspace?.(scope.folderWorkspaceId)?.folderPath ?? null
  }
  return splitWorktreeIdForFilesystem(worktreeId)?.worktreePath ?? null
}

function resolveRepoForWorktree(
  store: VocabularyStoreView,
  worktreeId: string,
  explicitHostId?: ExecutionHostId | null
): Repo | undefined {
  const scope = parseWorkspaceKey(worktreeId)
  if (scope?.type === 'folder') {
    return undefined
  }
  const repoId = getRepoIdFromWorktreeId(worktreeId)
  const normalizedHostId = normalizeExecutionHostId(explicitHostId)
  if (normalizedHostId && store.getRepos) {
    const matched = createRepoRowExecutionHostLookup(store.getRepos()).byHost(
      repoId,
      normalizedHostId
    )
    if (matched) {
      return matched
    }
  }
  return store.getRepo(repoId)
}

function resolveExecutionHostId(
  context: Pick<DictationContext, 'executionHostId'> | undefined,
  repo: Repo | undefined,
  folderWorkspace: VocabularyFolderWorkspaceView | undefined
): ExecutionHostId {
  const explicitHostId = normalizeExecutionHostId(context?.executionHostId)
  if (explicitHostId) {
    return explicitHostId
  }
  if (repo) {
    const repoHost = getRepoExecutionHostId(repo)
    if (isRemoteExecutionHostId(repoHost)) {
      return repoHost
    }
  }
  if (folderWorkspace) {
    const folderHost = getRepoExecutionHostId(folderWorkspace)
    if (isRemoteExecutionHostId(folderHost)) {
      return folderHost
    }
  }
  return LOCAL_EXECUTION_HOST_ID
}

function makeScanCacheKey(
  worktreeId: string,
  worktreePath: string,
  openFiles: readonly OpenWorkspaceFileInput[],
  conversationTexts: readonly string[]
): string {
  const hasher = createHash('sha256')
  hasher.update(worktreeId)
  hasher.update('\0')
  hasher.update(worktreePath)
  for (const file of openFiles) {
    hasher.update('\0f:')
    hasher.update(file.filePath)
    hasher.update(file.active ? ':1' : ':0')
    if (file.dirtyDraftContent !== undefined) {
      // Hash bounded draft content so same-length edits invalidate the cache immediately.
      hasher.update(':d:')
      hasher.update(file.dirtyDraftContent.slice(0, MAX_DRAFT_CACHE_BYTES))
    }
  }
  for (const text of conversationTexts) {
    hasher.update('\0c:')
    hasher.update(text)
  }
  return hasher.digest('hex').slice(0, 24)
}

async function getCachedWorkspaceSymbols({
  worktreeId,
  worktreePath,
  openFiles,
  conversationTexts,
  now
}: {
  worktreeId: string
  worktreePath: string
  openFiles: readonly OpenWorkspaceFileInput[]
  conversationTexts: readonly string[]
  now: number
}): Promise<WorkspaceSymbolCandidate[]> {
  const key = makeScanCacheKey(worktreeId, worktreePath, openFiles, conversationTexts)
  const cached = scanCache.get(key)
  if (cached && cached.expiresAt > now) {
    return cached.candidates
  }
  const existing = inFlightScans.get(key)
  if (existing) {
    return existing
  }
  const pending = scanWorkspaceSymbolsWithStatus({
    worktreePath,
    openFiles,
    conversationTexts
  })
    .then(({ candidates, completed }) => {
      // Only cache completed scans so aborted/unreadable runs retry cleanly next time.
      if (completed) {
        scanCache.set(key, { expiresAt: Date.now() + CACHE_TTL_MS, candidates })
        evictOverflowCacheEntries()
      }
      return candidates
    })
    .finally(() => {
      if (inFlightScans.get(key) === pending) {
        inFlightScans.delete(key)
      }
    })
  inFlightScans.set(key, pending)
  return pending
}

async function getCachedRemoteWorkspaceSymbols({
  executionHostId,
  worktreeId,
  openFileRelativePaths,
  conversationTexts,
  timeoutMs,
  now,
  remoteDeps
}: {
  executionHostId: ExecutionHostId
  worktreeId: string
  openFileRelativePaths: readonly string[]
  conversationTexts: readonly string[]
  timeoutMs?: number
  now: number
  remoteDeps?: RemoteWorkspaceVocabularyDeps
}): Promise<WorkspaceSymbolCandidate[]> {
  const key = makeRemoteScanCacheKey(
    executionHostId,
    worktreeId,
    openFileRelativePaths,
    conversationTexts
  )
  const cached = scanCache.get(key)
  if (cached && cached.expiresAt > now) {
    return cached.candidates
  }
  const existing = inFlightScans.get(key)
  if (existing) {
    return existing
  }
  const pending = scanRemoteWorkspaceSymbols({
    executionHostId,
    worktreeId,
    openFileRelativePaths,
    conversationTexts,
    timeoutMs,
    deps: remoteDeps
  })
    .then(({ candidates, completed }) => {
      // Never cache timed-out or aborted remote scans so a later warm-up or retry fetches fresh symbols.
      if (completed) {
        scanCache.set(key, { expiresAt: Date.now() + CACHE_TTL_MS, candidates })
        evictOverflowCacheEntries()
      }
      return candidates
    })
    .finally(() => {
      if (inFlightScans.get(key) === pending) {
        inFlightScans.delete(key)
      }
    })
  inFlightScans.set(key, pending)
  return pending
}

function conversationOnlyCandidates(texts: readonly string[]): WorkspaceSymbolCandidate[] {
  const counts = extractConversationIdentifiers(texts)
  return [...counts.entries()].map(([term, count]) => ({
    term,
    score: SCORE_CONVERSATION_ONLY_TERM + Math.min(count, 20)
  }))
}

type ExternalDictationVocabularyRequest = {
  store: VocabularyStoreView
  worktreeId: string | null
  worktreePath?: string | null
  repo?: Repo
  session?: WorkspaceSessionState | null
  openFiles?: readonly OpenWorkspaceFileInput[]
  conversationTexts?: readonly string[]
  readConversationTexts?: (worktreeId: string) => readonly string[]
  remoteDeps?: RemoteWorkspaceVocabularyDeps
  limit?: number
  now?: number
}

/**
 * Resolves a provider-neutral vocabulary snapshot for external consumers (CLI / RPC).
 * Strictly fail-closed unless the owning repository has `dictationVocabularySharing === true`.
 * Works even when Orca's built-in speech engine is disabled.
 */
export async function resolveExternalDictationVocabulary(
  request: ExternalDictationVocabularyRequest
): Promise<DictationVocabularySnapshot> {
  const now = request.now ?? Date.now()
  const worktreeId = request.worktreeId
  if (!worktreeId) {
    return buildSnapshot({ worktreeId: null, repoId: null, shared: false, entries: [], now })
  }
  const repo = request.repo ?? resolveRepoForWorktree(request.store, worktreeId)
  if (!repo || repo.dictationVocabularySharing !== true) {
    return buildSnapshot({
      worktreeId,
      repoId: repo?.id ?? null,
      shared: false,
      entries: [],
      now
    })
  }
  const executionHostId = resolveExecutionHostId(undefined, repo, undefined)
  if (isRemoteExecutionHostId(executionHostId)) {
    // Delegate remote external-sharing queries to the owning host so it authoritatively checks its
    // own `dictationVocabularySharing` setting and scans its own worktree with race-safe containment.
    const remoteSnapshot = await fetchRemoteExternalDictationVocabulary({
      executionHostId,
      worktreeId,
      limit: clampDictationVocabularyLimit(request.limit),
      deps: request.remoteDeps
    })
    if (remoteSnapshot && remoteSnapshot.shared) {
      return remoteSnapshot
    }
    return buildSnapshot({
      worktreeId,
      repoId: repo.id,
      shared: false,
      entries: [],
      now
    })
  }
  const manualTerms = dictationTermsFor(request.store.getSettings().voice, repo)
  const conversationTexts =
    request.conversationTexts ?? request.readConversationTexts?.(worktreeId) ?? []
  const session = request.session ?? request.store.getWorkspaceSession?.()
  const worktreePath = resolveWorktreePathFromStore(
    request.store,
    worktreeId,
    request.worktreePath ?? undefined
  )
  const openFiles = request.openFiles ?? extractOpenFilesFromSession(session, worktreeId)
  const workspaceCandidates = worktreePath
    ? await getCachedWorkspaceSymbols({
        worktreeId,
        worktreePath,
        openFiles,
        conversationTexts,
        now
      })
    : conversationOnlyCandidates(conversationTexts)
  const entries = buildDictationVocabularyEntries({
    manualTerms,
    workspaceCandidates,
    limit: clampDictationVocabularyLimit(request.limit)
  })
  return buildSnapshot({
    worktreeId,
    repoId: repo.id,
    shared: true,
    entries,
    now
  })
}

function openFilesFromContext(
  store: VocabularyStoreView,
  worktreeId: string,
  context: DictationContext | undefined
): OpenWorkspaceFileInput[] {
  const sessionFiles = collectAllSessionOpenFiles(store.getWorkspaceSession?.(), worktreeId)
  if (!context?.openFilePaths || context.openFilePaths.length === 0) {
    return sessionFiles.slice(0, MAX_OPEN_FILES_INPUT)
  }
  const sessionByNormalizedPath = new Map<string, OpenWorkspaceFileInput>()
  for (const entry of sessionFiles) {
    const key = normalizeRuntimePathForComparison(entry.filePath)
    if (!sessionByNormalizedPath.has(key)) {
      sessionByNormalizedPath.set(key, entry)
    }
  }
  const merged: OpenWorkspaceFileInput[] = []
  const seen = new Set<string>()
  for (let index = 0; index < context.openFilePaths.length; index += 1) {
    if (merged.length >= MAX_OPEN_FILES_INPUT) {
      break
    }
    const filePath = context.openFilePaths[index]!
    const key = normalizeRuntimePathForComparison(filePath)
    if (!key || seen.has(key)) {
      continue
    }
    seen.add(key)
    const sessionMatch = sessionByNormalizedPath.get(key)
    merged.push({
      filePath: sessionMatch?.filePath ?? filePath,
      active: index === 0 || Boolean(sessionMatch?.active),
      ...(sessionMatch?.dirtyDraftContent !== undefined
        ? { dirtyDraftContent: sessionMatch.dirtyDraftContent }
        : {})
    })
  }
  for (const entry of sessionFiles) {
    if (merged.length >= MAX_OPEN_FILES_INPUT) {
      break
    }
    const key = normalizeRuntimePathForComparison(entry.filePath)
    if (!key || seen.has(key)) {
      continue
    }
    seen.add(key)
    merged.push(entry)
  }
  return merged
}

function conversationTextsFromContext(
  worktreeId: string,
  context: DictationContext | undefined,
  readConversationTexts?: (worktreeId: string) => readonly string[]
): string[] {
  const fromContext = context?.conversationTerms?.length
    ? [context.conversationTerms.join(' ')]
    : []
  const fromHost = readConversationTexts ? [...readConversationTexts(worktreeId)] : []
  return [...fromContext, ...fromHost]
}

/**
 * Resolves merged manual + workspace DictationTerms for Orca's built-in dictation pipeline.
 * Routes remote SSH/runtime workspaces to their owning execution host (never scanning local disk)
 * and falls back cleanly on timeout or unreachable hosts.
 */
export async function resolveBuiltInDictationTerms(
  store: VocabularyStoreView,
  context: DictationContext | undefined,
  options: {
    timeoutMs?: number
    limit?: number
    readConversationTexts?: (worktreeId: string) => readonly string[]
    remoteDeps?: RemoteWorkspaceVocabularyDeps
  } = {}
): Promise<DictationTerm[]> {
  const voice = store.getSettings().voice
  const worktreeId = context?.worktreeId
  const repo = worktreeId
    ? resolveRepoForWorktree(store, worktreeId, context?.executionHostId)
    : undefined
  const folderWorkspace = worktreeId ? resolveFolderWorkspace(store, worktreeId) : undefined
  const manualTerms = dictationTermsFor(voice, {
    dictationTerms: context?.repoTerms ?? repo?.dictationTerms,
    displayName: context?.repoName ?? repo?.displayName
  })
  if (voice?.dictationWorkspaceVocabulary === false || !worktreeId) {
    return manualTerms
  }
  const conversationTexts = conversationTextsFromContext(
    worktreeId,
    context,
    options.readConversationTexts
  )
  const executionHostId = resolveExecutionHostId(context, repo, folderWorkspace)
  if (isRemoteExecutionHostId(executionHostId)) {
    const remotePromise = getCachedRemoteWorkspaceSymbols({
      executionHostId,
      worktreeId,
      openFileRelativePaths: collectRemoteOpenRelativePaths(
        executionHostId,
        store.getWorkspaceSession?.(),
        worktreeId,
        context?.openFileRelativePaths
      ),
      conversationTexts,
      timeoutMs: options.timeoutMs,
      now: Date.now(),
      remoteDeps: options.remoteDeps
    })
    const candidates =
      (await awaitBounded(remotePromise, options.timeoutMs)) ??
      conversationOnlyCandidates(conversationTexts)
    if (candidates.length === 0) {
      return manualTerms
    }
    const entries = buildDictationVocabularyEntries({
      manualTerms,
      workspaceCandidates: candidates,
      limit: options.limit ?? DEFAULT_DICTATION_VOCABULARY_LIMIT
    })
    return mergeDictationTermsWithWorkspaceVocabulary(manualTerms, entries)
  }
  const worktreePath = resolveWorktreePathFromStore(store, worktreeId, context?.worktreePath)
  if (!worktreePath) {
    return manualTerms
  }
  const scanPromise = getCachedWorkspaceSymbols({
    worktreeId,
    worktreePath,
    openFiles: openFilesFromContext(store, worktreeId, context),
    conversationTexts,
    now: Date.now()
  })
  const candidates = await awaitBounded(scanPromise, options.timeoutMs)
  if (!candidates || candidates.length === 0) {
    return manualTerms
  }
  const entries = buildDictationVocabularyEntries({
    manualTerms,
    workspaceCandidates: candidates,
    limit: options.limit ?? DEFAULT_DICTATION_VOCABULARY_LIMIT
  })
  return mergeDictationTermsWithWorkspaceVocabulary(manualTerms, entries)
}

/** Pre-populates the workspace symbol cache without blocking callers during worktree or tab switches. */
export async function warmWorkspaceDictationVocabulary(
  store: VocabularyStoreView,
  context: DictationContext | undefined,
  readConversationTexts?: (worktreeId: string) => readonly string[],
  remoteDeps?: RemoteWorkspaceVocabularyDeps
): Promise<void> {
  const voice = store.getSettings().voice
  if (voice?.dictationWorkspaceVocabulary === false || !context?.worktreeId) {
    return
  }
  const repo = resolveRepoForWorktree(store, context.worktreeId, context.executionHostId)
  const folderWorkspace = resolveFolderWorkspace(store, context.worktreeId)
  const executionHostId = resolveExecutionHostId(context, repo, folderWorkspace)
  const conversationTexts = conversationTextsFromContext(
    context.worktreeId,
    context,
    readConversationTexts
  )
  if (isRemoteExecutionHostId(executionHostId)) {
    await getCachedRemoteWorkspaceSymbols({
      executionHostId,
      worktreeId: context.worktreeId,
      openFileRelativePaths: collectRemoteOpenRelativePaths(
        executionHostId,
        store.getWorkspaceSession?.(),
        context.worktreeId,
        context.openFileRelativePaths
      ),
      conversationTexts,
      timeoutMs: DEFAULT_REMOTE_WARM_TIMEOUT_MS,
      now: Date.now(),
      remoteDeps
    }).catch(() => undefined)
    return
  }
  const worktreePath = resolveWorktreePathFromStore(store, context.worktreeId, context.worktreePath)
  if (!worktreePath) {
    return
  }
  await getCachedWorkspaceSymbols({
    worktreeId: context.worktreeId,
    worktreePath,
    openFiles: openFilesFromContext(store, context.worktreeId, context),
    conversationTexts,
    now: Date.now()
  }).catch(() => undefined)
}

async function awaitBounded<T>(
  promise: Promise<T>,
  timeoutMs: number | undefined
): Promise<T | null> {
  if (!timeoutMs || timeoutMs <= 0) {
    return promise.catch(() => null)
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      promise.catch(() => null),
      new Promise<null>((resolveTimer) => {
        timer = setTimeout(() => resolveTimer(null), timeoutMs)
      })
    ])
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer)
    }
  }
}
