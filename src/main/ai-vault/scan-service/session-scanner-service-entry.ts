import type { AiVaultSession } from '../../../shared/ai-vault/contracts/ai-vault-types'
import { setActiveSink } from '../../observability/tracer'
import { stripInternalCompileCacheEnv } from '../../../shared/runtime/internal-compile-cache-env'
import { requestSessionSearchRoots } from './session-scanner-service-root-request'
import { isAiVaultTitleAgent } from '../../../shared/ai-vault/contracts/ai-vault-session-title'
import { errorMessage } from '../../../shared/errors/error-message'
import type { AiVaultScanWork } from '#shared/ai-vault/scanning/ai-vault-scan-progress'
import { trackAiVaultScanProgress } from '../scan-lifecycle/ai-vault-scan-progress'
import { runScanReportingProgress } from './session-scanner-service-partial-stream'
import { readAiVaultFirstUserPrompt } from '../prompts/session-first-user-prompt-read'
import {
  flushSessionParseCachePersist,
  initSessionParseCachePersistence
} from '../parse-cache/session-parse-cache-persistence'
import { invalidateSessionParseCacheEntry } from '../parse-cache/session-parse-cache-store'
import { clearAntigravitySummaryCrossScanCache } from '../scanners/antigravity/session-scanner-antigravity-summaries-cross-scan-cache'
import { clearAntigravitySummaryTitleCache } from '../session-titles/session-title-antigravity-summary-titles'
import { SessionScannerServiceSearch } from './session-scanner-service-search'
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
  type AiVaultServiceResultValue
} from './session-scanner-service-protocol'
import {
  readAiVaultSessionTitlesFromFiles,
  type CachedAiVaultSessionTitle
} from '../session-titles/session-title-file-reader'
import { resolveHostReadableAiVaultTitleRequests } from '../session-titles/session-title-request-paths'
import {
  closeOpenCodeWslReaders,
  mergeOpenCodeWslReaders
} from '../scanners/opencode/reader-transport/session-scanner-opencode-wsl-client'
import { listLocalAiVaultSubagentSessions } from './session-subagent-reader'
import {
  noteWslDistroMayHaveStopped,
  noteWslDistroWoken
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

const controllers = new Map<number, AbortController>()
const cancelled = new Set<number>()
const pending = new Set<number>()
const titleIndex = new Map<string, CachedAiVaultSessionTitle>()
let titleIndexGeneration = 0
const invalidatedPaths = new Set<string>()
const idleTrim = new SessionScannerIdleMemoryTrim()
const canTrimIdleMemory = (): boolean =>
  !shuttingDown && controllers.size === 0 && sessionSearch.isIdle
const sessionSearch = new SessionScannerServiceSearch(
  requestSessionSearchRoots,
  ({ idle, status, epoch }) => {
    send({ type: 'searchState', idle, status, epoch })
    if (!idle) {
      idleTrim.clear()
      return
    }
    if (canTrimIdleMemory()) {
      idleTrim.schedule(canTrimIdleMemory, trimIdleMemory)
    }
  }
)
const trimIdleMemory = (): void => {
  sessionSearch.trimIdleCaches()
  clearAntigravitySummaryCrossScanCache()
  clearAntigravitySummaryTitleCache()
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
        idleTrim.schedule(canTrimIdleMemory, trimIdleMemory)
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
  if (sessionSearch.handles(request)) {
    return await sessionSearch.execute(request, signal)
  }
  const onProgress = (work: AiVaultScanWork) => send({ type: 'progress', id: request.id, work })
  if (request.operation === 'titles') {
    if (request.wslOpenCodeReaders) {
      mergeOpenCodeWslReaders(request.wslOpenCodeReaders)
    }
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
    return {
      operation: 'subagents',
      value: await listLocalAiVaultSubagentSessions(request.request)
    }
  }
  if (request.operation === 'firstPrompt') {
    return { operation: 'firstPrompt', value: await readAiVaultFirstUserPrompt(request.request) }
  }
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
  if (sessionSearch.handles(request)) {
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
  await sessionSearch.close()
  await Promise.allSettled([cacheLane, interactiveLane])
  await Promise.all([flushSessionParseCachePersist(), closeOpenCodeWslReaders()])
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
      sessionSearch.apply(raw.sessionSearch)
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
    sessionSearch.apply(raw.init)
    return
  }
  if (raw?.type === 'shutdown') {
    void shutdown()
    return
  }
  if (raw?.type === 'wslDistroNote' && typeof raw.distro === 'string') {
    if (raw.kind === 'stopped') {
      noteWslDistroMayHaveStopped(raw.distro, { shellExit: raw.shellExit === true })
    } else {
      noteWslDistroWoken(raw.distro)
    }
    return
  }
  if (isAiVaultServiceRequest(raw)) {
    queueRequest(raw)
  }
})

process.on('disconnect', () => void shutdown())
