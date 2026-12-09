import { parentPort, workerData } from 'node:worker_threads'
import { installWorkerSendLedger } from '../../../worker-threads/worker-send-ledger'
import { readCodexStateDbIndexedThreads } from '../index/codex-state-db'
import { runCodexSessionBackfillAndHealPass } from './codex-session-backfill'
import type {
  CodexSessionBackfillPaths,
  CodexSessionBackfillSummary
} from './codex-session-backfill-types'

installWorkerSendLedger('orca-codex-history-backfill')

export type CodexHistoryBackfillWorkerHealInvocation = {
  command: string
  args: string[]
  cliPath: string | null
  env?: Record<string, string>
}

export type CodexHistoryBackfillWorkerInput = {
  paths: CodexSessionBackfillPaths
  boundedScan?: boolean
  fullScanRequired?: boolean
  ignoreCompletionMarker?: boolean
  retainPendingScanDates?: boolean
  healInvocation: CodexHistoryBackfillWorkerHealInvocation
  sqliteHomeEnv: string | null
  wslDistroBlocked: boolean
}

export type CodexHistoryBackfillWorkerReply =
  | { type: 'progress' }
  | { type: 'certify-request' }
  | { type: 'done'; ok: true; summary: CodexSessionBackfillSummary | null }
  | { type: 'done'; ok: false; error: string }

export type CodexHistoryBackfillMainMessage =
  | { type: 'stop' }
  | { type: 'certify-reply'; allowed: boolean; generationCurrent: boolean }

const PROGRESS_INTERVAL_MS = 500
const CERTIFY_REPLY_TIMEOUT_MS = 10_000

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
    typeof value.wslDistroBlocked === 'boolean'
  )
}

function isMainMessage(value: unknown): value is CodexHistoryBackfillMainMessage {
  if (!value || typeof value !== 'object' || !('type' in value)) {
    return false
  }
  if (value.type === 'stop') {
    return true
  }
  return (
    value.type === 'certify-reply' &&
    'allowed' in value &&
    typeof value.allowed === 'boolean' &&
    'generationCurrent' in value &&
    typeof value.generationCurrent === 'boolean'
  )
}

let stopped = false
let pendingCertify: ((reply: { allowed: boolean; generationCurrent: boolean }) => void) | null =
  null

const onMessage = (message: unknown): void => {
  if (!isMainMessage(message)) {
    return
  }
  if (message.type === 'stop') {
    stopped = true
    const resolve = pendingCertify
    pendingCertify = null
    resolve?.({ allowed: false, generationCurrent: false })
    return
  }
  const resolve = pendingCertify
  pendingCertify = null
  resolve?.({ allowed: message.allowed, generationCurrent: message.generationCurrent })
}

port.on('message', onMessage)

function requestMarkerCertification(): Promise<{ allowed: boolean; generationCurrent: boolean }> {
  if (stopped) {
    return Promise.resolve({ allowed: false, generationCurrent: false })
  }
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      if (pendingCertify === finish) {
        pendingCertify = null
        resolve({ allowed: false, generationCurrent: false })
      }
    }, CERTIFY_REPLY_TIMEOUT_MS)
    timer.unref()
    const finish = (reply: { allowed: boolean; generationCurrent: boolean }): void => {
      clearTimeout(timer)
      resolve(reply)
    }
    pendingCertify = finish
    const req: CodexHistoryBackfillWorkerReply = { type: 'certify-request' }
    port.postMessage(req)
  })
}

// Defer past module evaluation so UtilityWorkerHost observes LOADED before the pass starts.
setImmediate(() => {
  void (async () => {
    try {
      if (!isWorkerInput(workerData)) {
        throw new Error('Invalid Codex history backfill worker input.')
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
      const summary = await runCodexSessionBackfillAndHealPass(workerData.paths, {
        shouldStop: () => stopped,
        boundedScan: workerData.boundedScan,
        fullScanRequired: workerData.fullScanRequired,
        ignoreCompletionMarker: workerData.ignoreCompletionMarker,
        retainPendingScanDates: workerData.retainPendingScanDates,
        onProgress: () => emitProgress(),
        requestMarkerCertification,
        healOptions: {
          buildInvocation: (_codexHomePath, timeoutMs) => ({
            ...workerData.healInvocation,
            timeoutMs
          }),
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
      const reply: CodexHistoryBackfillWorkerReply = { type: 'done', ok: true, summary }
      port.postMessage(reply)
    } catch (error) {
      const reply: CodexHistoryBackfillWorkerReply = {
        type: 'done',
        ok: false,
        error: error instanceof Error ? error.message : String(error)
      }
      port.postMessage(reply)
    } finally {
      port.off('message', onMessage)
    }
  })()
})
