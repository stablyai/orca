import type { AiVaultSession } from '../../../shared/ai-vault/contracts/ai-vault-types'
import { setActiveSink } from '../../observability/tracer'
import { stripInternalCompileCacheEnv } from '../../../shared/runtime/internal-compile-cache-env'
import { requestSessionSearchRoots } from './session-scanner-service-root-request'
import { isAiVaultTitleAgent } from '../../../shared/ai-vault/contracts/ai-vault-session-title'
import { errorMessage } from '../../../shared/errors/error-message'
import type { AiVaultScanWork } from '#shared/ai-vault/scanning/ai-vault-scan-progress'
import { createAiVaultScanCancelledError } from '../scan-lifecycle/ai-vault-scan-cancellation'
import { trackAiVaultScanProgress } from '../scan-lifecycle/ai-vault-scan-progress'
import type { runScanReportingProgress as runScanReportingProgressFn } from './session-scanner-service-partial-stream'
import type { readAiVaultFirstUserPrompt as readAiVaultFirstUserPromptFn } from '../prompts/session-first-user-prompt-read'
import {
  flushSessionParseCachePersist,
  initSessionParseCachePersistence
} from '../parse-cache/session-parse-cache-persistence'
import { invalidateSessionParseCacheEntry } from '../parse-cache/session-parse-cache-store'
import type { SessionScannerServiceSearch } from './session-scanner-service-search'
import {
  sendAiVaultServiceResult,
  SessionScannerIdleMemoryTrim
} from './session-scanner-service-result-stream'
import {
  AI_VAULT_SERVICE_PROTOCOL_VERSION,
  aiVaultServiceLane,
  cacheServiceTitle,
  isAiVaultServiceRequest,
  type AiVaultServiceChildMessage,
  type AiVaultServiceParentMessage,
  type AiVaultServiceRequest,
  type AiVaultServiceResultValue,
  type AiVaultSessionSearchInit
} from './session-scanner-service-protocol'
import type {
  CachedAiVaultSessionTitle,
  readAiVaultSessionTitlesFromFiles as readAiVaultSessionTitlesFromFilesFn
} from '../session-titles/session-title-file-reader'
import type { resolveHostReadableAiVaultTitleRequests as resolveHostReadableAiVaultTitleRequestsFn } from '../session-titles/session-title-request-paths'
import type {
  closeOpenCodeWslReaders as closeOpenCodeWslReadersFn,
  mergeOpenCodeWslReaders as mergeOpenCodeWslReadersFn
} from '../scanners/opencode/reader-transport/session-scanner-opencode-wsl-client'
import type { listLocalAiVaultSubagentSessions as listLocalAiVaultSubagentSessionsFn } from './session-subagent-reader'
import type {
  noteWslDistroMayHaveStopped as noteWslDistroMayHaveStoppedFn,
  noteWslDistroWoken as noteWslDistroWokenFn
} from '../../wsl/discovery/wsl-background-distro-gate'

if (!process.send) {
  throw new Error('AI Vault service requires a parent IPC channel.')
}
stripInternalCompileCacheEnv()

setActiveSink({
  push: (record) => {
    if (process.connected) {
      // Traces can finish during teardown, so a closed channel must not interrupt the cache flush.
      process.send?.({ type: 'trace', record }, () => {})
    }
  },
  flush() {},
  close() {}
})

type SearchRequest = Extract<
  AiVaultServiceRequest,
  { operation: 'searchSessions' | 'searchStatus' | 'searchReconcile' | 'searchClear' }
>

function isSearchRequest(request: AiVaultServiceRequest): request is SearchRequest {
  return (
    request.operation === 'searchSessions' ||
    request.operation === 'searchStatus' ||
    request.operation === 'searchReconcile' ||
    request.operation === 'searchClear'
  )
}

const controllers = new Map<number, AbortController>()
const cancelled = new Set<number>()
const pending = new Set<number>()
const titleIndex = new Map<string, CachedAiVaultSessionTitle>()
let titleIndexGeneration = 0
const invalidatedPaths = new Set<string>()
const idleTrim = new SessionScannerIdleMemoryTrim()
let sessionSearchInstance: SessionScannerServiceSearch | null = null
let sessionSearchLoading: Promise<SessionScannerServiceSearch> | null = null
let searchApplyQueue: Promise<void> = Promise.resolve()
let searchApplyPending = 0
const canTrimIdleMemory = (): boolean =>
  !shuttingDown &&
  controllers.size === 0 &&
  searchApplyPending === 0 &&
  (sessionSearchInstance?.isIdle ?? true)

function ensureSessionSearch(): Promise<SessionScannerServiceSearch> {
  if (sessionSearchInstance) {
    return Promise.resolve(sessionSearchInstance)
  }
  if (!sessionSearchLoading) {
    sessionSearchLoading = import('./session-scanner-service-search')
      .then(({ SessionScannerServiceSearch }) => {
        sessionSearchInstance = new SessionScannerServiceSearch(
          requestSessionSearchRoots,
          ({ idle, status, epoch }) => {
            send({ type: 'searchState', idle, status, epoch })
            if (!idle) {
              idleTrim.clear()
              return
            }
            if (canTrimIdleMemory()) {
              idleTrim.schedule(canTrimIdleMemory)
            }
          }
        )
        return sessionSearchInstance
      })
      .catch((error: unknown) => {
        sessionSearchLoading = null
        throw error
      })
  }
  return sessionSearchLoading
}

function enqueueSessionSearchApply(init: AiVaultSessionSearchInit): void {
  searchApplyPending++
  searchApplyQueue = searchApplyQueue
    .then(async () => {
      if (shuttingDown) {
        return
      }
      const search = await ensureSessionSearch()
      if (shuttingDown) {
        return
      }
      void search.apply(init)
    })
    .catch((error: unknown) => {
      console.warn('[ai-vault-search]', error)
    })
    .finally(() => {
      searchApplyPending--
    })
}

let cachedRunScanReportingProgress: typeof runScanReportingProgressFn | undefined
let cachedReadTitles: typeof readAiVaultSessionTitlesFromFilesFn | undefined
let cachedResolveTitleRequests: typeof resolveHostReadableAiVaultTitleRequestsFn | undefined
let cachedListSubagents: typeof listLocalAiVaultSubagentSessionsFn | undefined
let cachedReadFirstPrompt: typeof readAiVaultFirstUserPromptFn | undefined
let cachedOpenCodeWslReaders:
  | {
      closeOpenCodeWslReaders: typeof closeOpenCodeWslReadersFn
      mergeOpenCodeWslReaders: typeof mergeOpenCodeWslReadersFn
    }
  | undefined
let cachedWslDistroGate:
  | {
      noteWslDistroMayHaveStopped: typeof noteWslDistroMayHaveStoppedFn
      noteWslDistroWoken: typeof noteWslDistroWokenFn
    }
  | undefined
let wslDistroNoteQueue: Promise<void> = Promise.resolve()

async function loadOpenCodeWslReaders(): Promise<{
  closeOpenCodeWslReaders: typeof closeOpenCodeWslReadersFn
  mergeOpenCodeWslReaders: typeof mergeOpenCodeWslReadersFn
}> {
  if (cachedOpenCodeWslReaders) {
    return cachedOpenCodeWslReaders
  }
  const mod =
    await import('../scanners/opencode/reader-transport/session-scanner-opencode-wsl-client')
  cachedOpenCodeWslReaders = {
    closeOpenCodeWslReaders: mod.closeOpenCodeWslReaders,
    mergeOpenCodeWslReaders: mod.mergeOpenCodeWslReaders
  }
  return cachedOpenCodeWslReaders
}

async function ensureOpenCodeWslReadersPreloadedOnWindows(): Promise<void> {
  if (process.platform === 'win32' && !cachedOpenCodeWslReaders) {
    await loadOpenCodeWslReaders()
  }
}

function enqueueWslDistroNote(kind: 'stopped' | 'woken', distro: string, shellExit: boolean): void {
  wslDistroNoteQueue = wslDistroNoteQueue
    .then(async () => {
      if (!cachedWslDistroGate) {
        const mod = await import('../../wsl/discovery/wsl-background-distro-gate')
        cachedWslDistroGate = {
          noteWslDistroMayHaveStopped: mod.noteWslDistroMayHaveStopped,
          noteWslDistroWoken: mod.noteWslDistroWoken
        }
      }
      if (kind === 'stopped') {
        cachedWslDistroGate.noteWslDistroMayHaveStopped(distro, { shellExit })
      } else {
        cachedWslDistroGate.noteWslDistroWoken(distro)
      }
    })
    .catch((error: unknown) => {
      console.warn('[ai-vault] wslDistroNote failed:', error)
    })
}

async function loadRunScanReportingProgress(): Promise<typeof runScanReportingProgressFn> {
  return (cachedRunScanReportingProgress ??= (
    await import('./session-scanner-service-partial-stream')
  ).runScanReportingProgress)
}

async function loadTitleReaders(): Promise<{
  readAiVaultSessionTitlesFromFiles: typeof readAiVaultSessionTitlesFromFilesFn
  resolveHostReadableAiVaultTitleRequests: typeof resolveHostReadableAiVaultTitleRequestsFn
}> {
  if (cachedReadTitles && cachedResolveTitleRequests) {
    return {
      readAiVaultSessionTitlesFromFiles: cachedReadTitles,
      resolveHostReadableAiVaultTitleRequests: cachedResolveTitleRequests
    }
  }
  const [readerMod, pathMod] = await Promise.all([
    import('../session-titles/session-title-file-reader'),
    import('../session-titles/session-title-request-paths')
  ])
  cachedReadTitles = readerMod.readAiVaultSessionTitlesFromFiles
  cachedResolveTitleRequests = pathMod.resolveHostReadableAiVaultTitleRequests
  return {
    readAiVaultSessionTitlesFromFiles: cachedReadTitles,
    resolveHostReadableAiVaultTitleRequests: cachedResolveTitleRequests
  }
}

async function loadListSubagents(): Promise<typeof listLocalAiVaultSubagentSessionsFn> {
  return (cachedListSubagents ??= (await import('./session-subagent-reader'))
    .listLocalAiVaultSubagentSessions)
}

async function loadReadFirstPrompt(): Promise<typeof readAiVaultFirstUserPromptFn> {
  return (cachedReadFirstPrompt ??= (await import('../prompts/session-first-user-prompt-read'))
    .readAiVaultFirstUserPrompt)
}
let initialized = false
let shuttingDown = false
let cacheLane = Promise.resolve()
let interactiveLane = Promise.resolve()

function send(message: AiVaultServiceChildMessage): void {
  process.send?.(message)
}

function titleKey(request: { agent: string; sessionId: string }): string {
  return `${request.agent}\0${request.sessionId}`
}

// Pages go out inside the request, so a cancel still aborts them and invalidations wait until they finish.
async function executeRequest(request: AiVaultServiceRequest): Promise<void> {
  const controller = new AbortController()
  controllers.set(request.id, controller)
  try {
    if (cancelled.delete(request.id)) {
      controller.abort()
    }
    const titleGeneration = titleIndexGeneration
    await sendAiVaultServiceResult(
      request.id,
      await computeRequest(request, controller.signal),
      () => controller.signal.aborted,
      (sessions) => cacheSessionTitles(sessions, titleGeneration)
    )
  } finally {
    controllers.delete(request.id)
    cancelled.delete(request.id)
    for (const path of invalidatedPaths) {
      invalidateSessionParseCacheEntry(path)
    }
    // Stop re-evicting paths once every read that could overlap the invalidation has finished.
    if (controllers.size === 0) {
      invalidatedPaths.clear()
      if (canTrimIdleMemory()) {
        idleTrim.schedule(canTrimIdleMemory)
      }
    }
  }
}

// An invalidation during paging cleared the title index; later pages must not refill it.
function cacheSessionTitles(sessions: readonly AiVaultSession[], generation: number): void {
  if (generation !== titleIndexGeneration) {
    return
  }
  for (const session of sessions) {
    if (isAiVaultTitleAgent(session.agent) && session.title.trim()) {
      cacheServiceTitle(titleIndex, {
        agent: session.agent,
        sessionId: session.sessionId,
        title: session.title.trim(),
        ...(session.titleKind ? { kind: session.titleKind } : { transcriptPath: session.filePath })
      })
    }
  }
}

async function computeRequest(
  request: AiVaultServiceRequest,
  signal: AbortSignal
): Promise<AiVaultServiceResultValue> {
  await wslDistroNoteQueue
  if (isSearchRequest(request)) {
    await searchApplyQueue
    if (shuttingDown || signal.aborted) {
      throw createAiVaultScanCancelledError()
    }
    const search = await ensureSessionSearch()
    if (shuttingDown || signal.aborted) {
      throw createAiVaultScanCancelledError()
    }
    return await search.execute(request, signal)
  }
  const onProgress = (work: AiVaultScanWork) => send({ type: 'progress', id: request.id, work })
  if (request.operation === 'titles') {
    if (signal.aborted) {
      return { operation: 'titles', value: { titles: [] } }
    }
    if (request.wslOpenCodeReaders) {
      ;(await loadOpenCodeWslReaders()).mergeOpenCodeWslReaders(request.wslOpenCodeReaders)
    }
    const { readAiVaultSessionTitlesFromFiles, resolveHostReadableAiVaultTitleRequests } =
      await loadTitleReaders()
    const requests = await resolveHostReadableAiVaultTitleRequests(request.requests, signal)
    const stopProgress = trackAiVaultScanProgress(signal, onProgress)
    try {
      return {
        operation: 'titles',
        value: await readAiVaultSessionTitlesFromFiles(requests, {
          signal,
          cache: {
            get: (entry) => titleIndex.get(titleKey(entry)) ?? null,
            set: (title) => cacheServiceTitle(titleIndex, title)
          }
        })
      }
    } finally {
      stopProgress()
    }
  }
  // These readers ignore the abort signal; OPERATIONS_IGNORING_CANCEL in the deadline module relies on it.
  if (request.operation === 'subagents') {
    const listLocalAiVaultSubagentSessions = await loadListSubagents()
    return {
      operation: 'subagents',
      value: await listLocalAiVaultSubagentSessions(request.request)
    }
  }
  if (request.operation === 'firstPrompt') {
    const [readAiVaultFirstUserPrompt] = await Promise.all([
      loadReadFirstPrompt(),
      ensureOpenCodeWslReadersPreloadedOnWindows()
    ])
    return { operation: 'firstPrompt', value: await readAiVaultFirstUserPrompt(request.request) }
  }
  if (signal.aborted) {
    throw createAiVaultScanCancelledError()
  }
  const [runScanReportingProgress] = await Promise.all([
    loadRunScanReportingProgress(),
    ensureOpenCodeWslReadersPreloadedOnWindows()
  ])
  const startedAt = performance.now()
  const { result, work, pages } = await runScanReportingProgress({
    options: request.options,
    signal,
    onProgress,
    onPartialSessions: (sessions) => send({ type: 'partialSessions', id: request.id, sessions })
  })
  return {
    operation: 'scan',
    value: { result, durationMs: performance.now() - startedAt, work },
    ...(pages ? { pages } : {})
  }
}

async function handleRequest(request: AiVaultServiceRequest): Promise<void> {
  try {
    await executeRequest(request)
  } catch (error) {
    send({ type: 'error', id: request.id, message: errorMessage(error), retryable: true })
  } finally {
    pending.delete(request.id)
    cancelled.delete(request.id)
  }
}

function queueRequest(request: AiVaultServiceRequest): void {
  if (pending.size >= 16) {
    send({
      type: 'error',
      id: request.id,
      message: 'AI Vault service queue is full.',
      retryable: true
    })
    return
  }
  idleTrim.clear()
  pending.add(request.id)
  // Why: search deadlines and cancellation start at admission, independent of the interactive lane.
  if (isSearchRequest(request)) {
    void handleRequest(request)
    return
  }
  if (aiVaultServiceLane(request.operation) === 'interactive') {
    interactiveLane = interactiveLane.then(() => handleRequest(request))
    return
  }
  cacheLane = cacheLane.then(() => handleRequest(request))
}

async function shutdown(): Promise<void> {
  if (shuttingDown) {
    return
  }
  shuttingDown = true
  idleTrim.clear()
  for (const controller of controllers.values()) {
    controller.abort()
  }
  await Promise.allSettled([searchApplyQueue, sessionSearchLoading])
  if (sessionSearchInstance) {
    await sessionSearchInstance.close().catch(() => {})
  }
  await Promise.allSettled([cacheLane, interactiveLane, wslDistroNoteQueue])
  await Promise.allSettled([
    flushSessionParseCachePersist(),
    cachedOpenCodeWslReaders
      ? cachedOpenCodeWslReaders.closeOpenCodeWslReaders()
      : Promise.resolve()
  ])
  if (process.connected) {
    process.disconnect?.()
  }
}

process.on('message', (raw: AiVaultServiceParentMessage) => {
  if (raw?.type === 'init') {
    if (initialized || raw.protocol !== AI_VAULT_SERVICE_PROTOCOL_VERSION) {
      void shutdown()
      return
    }
    initialized = true
    if (raw.sessionParseCache) {
      initSessionParseCachePersistence(raw.sessionParseCache)
    }
    if (Array.isArray(raw.pendingInvalidations)) {
      for (const path of raw.pendingInvalidations) {
        if (typeof path === 'string') {
          invalidateSessionParseCacheEntry(path)
        }
      }
    }
    if (raw.sessionSearch) {
      enqueueSessionSearchApply(raw.sessionSearch)
    }
    send({ type: 'ready', protocol: AI_VAULT_SERVICE_PROTOCOL_VERSION, pid: process.pid })
    return
  }
  if (!initialized || shuttingDown) {
    return
  }
  if (raw?.type === 'cancel') {
    if (!pending.has(raw.id)) {
      return
    }
    cancelled.add(raw.id)
    controllers.get(raw.id)?.abort()
    return
  }
  if (raw?.type === 'invalidate') {
    for (const path of raw.paths) {
      invalidatedPaths.delete(path)
      invalidatedPaths.add(path)
      invalidateSessionParseCacheEntry(path)
    }
    while (invalidatedPaths.size > 4_096) {
      const oldest = invalidatedPaths.values().next().value
      if (oldest === undefined) {
        break
      }
      invalidatedPaths.delete(oldest)
    }
    titleIndex.clear()
    titleIndexGeneration++
    send({ type: 'invalidated', generation: raw.generation })
    return
  }
  if (raw?.type === 'sessionSearch') {
    enqueueSessionSearchApply(raw.init)
    return
  }
  if (raw?.type === 'shutdown') {
    void shutdown()
    return
  }
  if (raw?.type === 'wslDistroNote' && typeof raw.distro === 'string') {
    enqueueWslDistroNote(
      raw.kind === 'stopped' ? 'stopped' : 'woken',
      raw.distro,
      raw.shellExit === true
    )
    return
  }
  if (isAiVaultServiceRequest(raw)) {
    queueRequest(raw)
  }
})

process.on('disconnect', () => void shutdown())
