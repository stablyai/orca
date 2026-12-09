import { parentPort, workerData } from 'node:worker_threads'
import {
  hasAppEnvironment,
  setAppEnvironment
} from '../../../../shared/app-lifecycle/app-environment'
import { installWorkerSendLedger } from '../../../worker-threads/worker-send-ledger'
import { readCodexStateDbIndexedThreads } from '../index/codex-state-db'
import { runCodexSessionBackfillAndHealPass } from './codex-session-backfill'
import type {
  CodexSessionBackfillMarkerCommit,
  CodexSessionBackfillPaths
} from './codex-session-backfill-types'
import type {
  CodexHistoryBackfillMainMessage,
  CodexHistoryBackfillWorkerAppEnv,
  CodexHistoryBackfillWorkerHealInvocation,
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

function isStringRecord(value: unknown): value is Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return false
  }
  return Object.values(value).every((entry) => typeof entry === 'string')
}

function isHealInvocation(value: unknown): value is CodexHistoryBackfillWorkerHealInvocation {
  if (!value || typeof value !== 'object') {
    return false
  }
  if (!('command' in value) || typeof value.command !== 'string') {
    return false
  }
  if (
    !('args' in value) ||
    !Array.isArray(value.args) ||
    !value.args.every((item) => typeof item === 'string')
  ) {
    return false
  }
  if (!('cliPath' in value) || (value.cliPath !== null && typeof value.cliPath !== 'string')) {
    return false
  }
  if ('env' in value && value.env !== undefined && !isStringRecord(value.env)) {
    return false
  }
  return true
}

function isBackfillPaths(value: unknown): value is CodexSessionBackfillPaths {
  if (!value || typeof value !== 'object') {
    return false
  }
  return (
    'managedSessionsRoot' in value &&
    typeof value.managedSessionsRoot === 'string' &&
    'systemSessionsRoot' in value &&
    typeof value.systemSessionsRoot === 'string' &&
    'markerPath' in value &&
    typeof value.markerPath === 'string'
  )
}

function isAppEnv(value: unknown): value is CodexHistoryBackfillWorkerAppEnv {
  if (!value || typeof value !== 'object') {
    return false
  }
  return (
    'isPackaged' in value &&
    typeof value.isPackaged === 'boolean' &&
    'appPath' in value &&
    typeof value.appPath === 'string' &&
    'userDataPath' in value &&
    typeof value.userDataPath === 'string'
  )
}

function isWorkerInput(value: unknown): value is CodexHistoryBackfillWorkerInput {
  if (!value || typeof value !== 'object') {
    return false
  }
  return (
    'paths' in value &&
    isBackfillPaths(value.paths) &&
    'healInvocation' in value &&
    isHealInvocation(value.healInvocation) &&
    'sqliteHomeEnv' in value &&
    (value.sqliteHomeEnv === null || typeof value.sqliteHomeEnv === 'string') &&
    'wslDistroBlocked' in value &&
    typeof value.wslDistroBlocked === 'boolean' &&
    'appEnv' in value &&
    (value.appEnv === null || isAppEnv(value.appEnv)) &&
    'knownInternalThreadIds' in value &&
    Array.isArray(value.knownInternalThreadIds) &&
    value.knownInternalThreadIds.every((id) => typeof id === 'string')
  )
}

function isMainMessage(value: unknown): value is CodexHistoryBackfillMainMessage {
  return Boolean(value && typeof value === 'object' && 'type' in value && value.type === 'stop')
}

let stopped = false
const stopController = new AbortController()

const onMessage = (message: unknown): void => {
  if (isMainMessage(message)) {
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
          const msg: CodexHistoryBackfillWorkerReply = { type: 'progress' }
          port.postMessage(msg)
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
            return {
              ...workerData.healInvocation,
              timeoutMs,
              signal: stopController.signal
            }
          },
          readIndexedThreads: async (codexHomePath, threadIds) => {
            emitProgress(true)
            if (workerData.wslDistroBlocked) {
              return { kind: 'unreadable', error: 'WSL distro is not running' }
            }
            return readCodexStateDbIndexedThreads(
              codexHomePath,
              workerData.sqliteHomeEnv,
              threadIds
            )
          },
          afterBatch: async () => {
            emitProgress(true)
          }
        }
      })
      const reply: CodexHistoryBackfillWorkerReply = {
        type: 'done',
        ok: true,
        summary,
        markerCommit,
        discoveredInternalThreadIds
      }
      port.postMessage(reply)
    } catch (error) {
      const reply: CodexHistoryBackfillWorkerReply = {
        type: 'done',
        ok: false,
        error: error instanceof Error ? error.message : String(error),
        discoveredInternalThreadIds
      }
      port.postMessage(reply)
    } finally {
      port.off('message', onMessage)
    }
  })()
})
