import { createHash } from 'node:crypto'
import type { Repo } from '#shared/repository/repo-types'
import {
  dictationTermsFor,
  type DictationTerm
} from '#shared/speech/dictation/dictation-dictionary'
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
import { scanWorkspaceSymbols, type OpenWorkspaceFileInput } from './workspace-symbol-scanner'

const CACHE_TTL_MS = 15_000
const MAX_CACHE_ENTRIES = 16
const MAX_OPEN_FILES_INPUT = 20

type VocabularyStoreView = {
  getSettings(): { voice?: VoiceSettings }
  getRepo(id: string): Repo | undefined
  getFolderWorkspace?: (id: string) => { folderPath: string } | undefined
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

function extractOpenFilesFromSession(
  session: WorkspaceSessionState | null | undefined,
  worktreeId: string
): OpenWorkspaceFileInput[] {
  const openFiles = session?.openFilesByWorktree?.[worktreeId]
  if (!openFiles || openFiles.length === 0) {
    return []
  }
  const activeFileId = session?.activeFileIdByWorktree?.[worktreeId] ?? null
  return openFiles.slice(0, MAX_OPEN_FILES_INPUT).map((file) => ({
    filePath: file.filePath,
    active: activeFileId !== null && file.filePath === activeFileId,
    ...(typeof file.dirtyDraftContent === 'string'
      ? { dirtyDraftContent: file.dirtyDraftContent }
      : {})
  }))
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

function resolveRepoForWorktree(store: VocabularyStoreView, worktreeId: string): Repo | undefined {
  const scope = parseWorkspaceKey(worktreeId)
  if (scope?.type === 'folder') {
    return undefined
  }
  return store.getRepo(getRepoIdFromWorktreeId(worktreeId))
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
      hasher.update(':d:')
      hasher.update(String(file.dirtyDraftContent.length))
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
  const pending = scanWorkspaceSymbols({
    worktreePath,
    openFiles,
    conversationTexts
  })
    .then((candidates) => {
      scanCache.set(key, { expiresAt: Date.now() + CACHE_TTL_MS, candidates })
      evictOverflowCacheEntries()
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

type ExternalDictationVocabularyRequest = {
  store: VocabularyStoreView
  worktreeId: string | null
  worktreePath?: string | null
  repo?: Repo
  session?: WorkspaceSessionState | null
  openFiles?: readonly OpenWorkspaceFileInput[]
  conversationTexts?: readonly string[]
  readConversationTexts?: (worktreeId: string) => readonly string[]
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
  const worktreePath = resolveWorktreePathFromStore(
    request.store,
    worktreeId,
    request.worktreePath ?? undefined
  )
  const manualTerms = dictationTermsFor(request.store.getSettings().voice, repo)
  const session = request.session ?? request.store.getWorkspaceSession?.()
  const openFiles = request.openFiles ?? extractOpenFilesFromSession(session, worktreeId)
  const conversationTexts =
    request.conversationTexts ?? request.readConversationTexts?.(worktreeId) ?? []
  const workspaceCandidates = worktreePath
    ? await getCachedWorkspaceSymbols({
        worktreeId,
        worktreePath,
        openFiles,
        conversationTexts,
        now
      })
    : []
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
  if (context?.openFilePaths && context.openFilePaths.length > 0) {
    return context.openFilePaths.slice(0, MAX_OPEN_FILES_INPUT).map((filePath, index) => ({
      filePath,
      active: index === 0
    }))
  }
  return extractOpenFilesFromSession(store.getWorkspaceSession?.(), worktreeId)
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
 * Falls back cleanly to manual terms when no worktree is active, when disabled, or if timed out.
 */
export async function resolveBuiltInDictationTerms(
  store: VocabularyStoreView,
  context: DictationContext | undefined,
  options: {
    timeoutMs?: number
    limit?: number
    readConversationTexts?: (worktreeId: string) => readonly string[]
  } = {}
): Promise<DictationTerm[]> {
  const voice = store.getSettings().voice
  const worktreeId = context?.worktreeId
  const repo = worktreeId ? resolveRepoForWorktree(store, worktreeId) : undefined
  const manualTerms = dictationTermsFor(voice, {
    dictationTerms: context?.repoTerms ?? repo?.dictationTerms,
    displayName: context?.repoName ?? repo?.displayName
  })
  if (voice?.dictationWorkspaceVocabulary === false || !worktreeId) {
    return manualTerms
  }
  const worktreePath = resolveWorktreePathFromStore(store, worktreeId, context?.worktreePath)
  if (!worktreePath) {
    return manualTerms
  }
  const scanPromise = getCachedWorkspaceSymbols({
    worktreeId,
    worktreePath,
    openFiles: openFilesFromContext(store, worktreeId, context),
    conversationTexts: conversationTextsFromContext(
      worktreeId,
      context,
      options.readConversationTexts
    ),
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
  readConversationTexts?: (worktreeId: string) => readonly string[]
): Promise<void> {
  const voice = store.getSettings().voice
  if (voice?.dictationWorkspaceVocabulary === false || !context?.worktreeId) {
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
    conversationTexts: conversationTextsFromContext(
      context.worktreeId,
      context,
      readConversationTexts
    ),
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
