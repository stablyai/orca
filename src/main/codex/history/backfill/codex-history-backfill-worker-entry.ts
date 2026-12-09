import { parentPort, workerData } from 'node:worker_threads'
import {
  hasAppEnvironment,
  setAppEnvironment
} from '../../../../shared/app-lifecycle/app-environment'
import { installWorkerSendLedger } from '../../../worker-threads/worker-send-ledger'
import { readCodexStateDbIndexedThreads } from '../index/codex-state-db'
import { runCodexSessionBackfillAndHealPass } from './codex-session-backfill'
import type { CodexSessionBackfillMarkerCommit } from './codex-session-backfill-types'
import type {
  CodexHistoryBackfillWorkerInput,
  CodexHistoryBackfillWorkerReply
} from './codex-history-backfill-worker-protocol'

installWorkerSendLedger('orca-codex-history-backfill')

const PROGRESS_INTERVAL_MS = 500
const rawPort = parentPort
if (!rawPort) {
  throw new Error('Codex history backfill worker requires a parent port.')
}
const port = rawPort

const isRecord = (v: unknown): v is Record<string, unknown> =>
  Boolean(v && typeof v === 'object' && !Array.isArray(v))

function isWorkerInput(v: unknown): v is CodexHistoryBackfillWorkerInput {
  if (!isRecord(v) || !isRecord(v.paths) || !isRecord(v.healInvocation)) {
    return false
  }
  const { paths, healInvocation, appEnv } = v
  return (
    typeof paths.managedSessionsRoot === 'string' &&
    typeof paths.systemSessionsRoot === 'string' &&
    typeof paths.markerPath === 'string' &&
    typeof healInvocation.command === 'string' &&
    Array.isArray(healInvocation.args) &&
    healInvocation.args.every((item) => typeof item === 'string') &&
    (healInvocation.cliPath === null || typeof healInvocation.cliPath === 'string') &&
    (healInvocation.env === undefined ||
      (isRecord(healInvocation.env) &&
        Object.values(healInvocation.env).every((entry) => typeof entry === 'string'))) &&
    (v.sqliteHomeEnv === null || typeof v.sqliteHomeEnv === 'string') &&
    typeof v.wslDistroBlocked === 'boolean' &&
    (appEnv === null ||
      (isRecord(appEnv) &&
        typeof appEnv.isPackaged === 'boolean' &&
        typeof appEnv.appPath === 'string' &&
        typeof appEnv.userDataPath === 'string')) &&
    Array.isArray(v.knownInternalThreadIds) &&
    v.knownInternalThreadIds.every((id) => typeof id === 'string')
  )
}

let stopped = false
const stopController = new AbortController()
const onMessage = (message: unknown): void => {
  if (isRecord(message) && message.type === 'stop') {
    stopped = true
    stopController.abort()
  }
}
port.on('message', onMessage)

// Defer past module evaluation so UtilityWorkerHost observes LOADED before the pass starts.
setImmediate(() => {
  void (async () => {
    const discoveredInternalThreadIds: string[] = []
    try {
      if (!isWorkerInput(workerData)) {
        throw new Error('Invalid Codex history backfill worker input.')
      }
      if (!hasAppEnvironment() && workerData.appEnv) {
        const { isPackaged, appPath, userDataPath } = workerData.appEnv
        setAppEnvironment({
          isPackaged: () => isPackaged,
          getAppPath: () => appPath,
          getVersion: () => '',
          getPath: (name) => (name === 'userData' ? userDataPath : ''),
          onWillQuit: () => () => undefined,
          exit: () => undefined,
          getAppMetrics: () => []
        })
      }
      let lastProgressAt = performance.now()
      const emitProgress = (force = false): void => {
        const now = performance.now()
        if (force || now - lastProgressAt >= PROGRESS_INTERVAL_MS) {
          lastProgressAt = now
          port.postMessage({ type: 'progress' } satisfies CodexHistoryBackfillWorkerReply)
        }
      }
      const internalCache = new Set<string>(workerData.knownInternalThreadIds)
      let markerCommit: CodexSessionBackfillMarkerCommit | null = null
      const summary = await runCodexSessionBackfillAndHealPass(workerData.paths, {
        shouldStop: () => stopped,
        boundedScan: workerData.boundedScan,
        fullScanRequired: workerData.fullScanRequired,
        ignoreCompletionMarker: workerData.ignoreCompletionMarker,
        retainPendingScanDates: workerData.retainPendingScanDates,
        onProgress: () => emitProgress(),
        onMarkerCommitReady: (commit) => {
          markerCommit = commit
        },
        healOptions: {
          onProgress: () => emitProgress(),
          knownInternalThreadIds: internalCache,
          onInternalThreadDetected: (threadId) => {
            discoveredInternalThreadIds.push(threadId)
          },
          buildInvocation: (_codexHomePath, timeoutMs) => {
            emitProgress(true)
            return { ...workerData.healInvocation, timeoutMs, signal: stopController.signal }
          },
          readIndexedThreads: async (codexHomePath, threadIds) => {
            emitProgress(true)
            return workerData.wslDistroBlocked
              ? { kind: 'unreadable', error: 'WSL distro is not running' }
              : readCodexStateDbIndexedThreads(codexHomePath, workerData.sqliteHomeEnv, threadIds)
          },
          afterBatch: async () => emitProgress(true)
        }
      })
      port.postMessage({
        type: 'done',
        ok: true,
        summary,
        markerCommit,
        discoveredInternalThreadIds
      } satisfies CodexHistoryBackfillWorkerReply)
    } catch (error) {
      port.postMessage({
        type: 'done',
        ok: false,
        error: error instanceof Error ? error.message : String(error),
        discoveredInternalThreadIds
      } satisfies CodexHistoryBackfillWorkerReply)
    } finally {
      port.off('message', onMessage)
    }
  })()
})
