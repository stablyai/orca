import { access } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { withTimeout } from '../../../../shared/concurrency/promise-timeout-fallback'
import { parseWslUncPath } from '../../../../shared/file-access/wsl-paths'
import { CODEX_SHORT_LIVED_PROBE_APP_SERVER_ARGS } from '../../../codex-cli/codex-read-only-app-server-args'
import { resolveCodexCommandForSpawn } from '../../../codex-cli/command'
import {
  heavyWorkersPauseMessage,
  spawnHeavyWorker
} from '../../../utility-worker-host/heavy-worker-spawn'
import type { HostedWorkerThread } from '../../../utility-worker-host/utility-worker-host-protocol'
import {
  currentWorkerEntryLayout,
  resolveWorkerThreadEntryPath
} from '../../../worker-threads/worker-thread-entry-path'
import {
  getCodexSessionBackfillStateDirPath,
  getSystemCodexHomePath,
  resolveOrcaManagedCodexHomePath
} from '../../configuration/homes/codex-home-paths'
import { isBackfillDistroBlocked } from '../index/codex-backfill-wsl-gate'
import {
  hasActiveCodexRolloutDeletionHolds,
  registerCodexRolloutDeletionStopper,
  waitForCodexRolloutDeletionHoldsToClear
} from '../rollouts/codex-rollout-deletion-guard'
import { captureCodexSessionBackfillMarkerGeneration } from './codex-session-backfill-marker'
import type {
  CodexSessionBackfillOptions,
  CodexSessionBackfillPaths,
  CodexSessionBackfillSummary
} from './codex-session-backfill-types'
import type {
  CodexHistoryBackfillMainMessage,
  CodexHistoryBackfillWorkerInput,
  CodexHistoryBackfillWorkerReply
} from './codex-history-backfill-worker-entry'

const WORKER_FILENAME = 'codex-history-backfill-worker-entry.js'
export const BACKFILL_WORKER_INACTIVITY_TIMEOUT_MS = 3 * 60_000
const STOP_GRACE_MS = 5_000
const TERMINATE_GRACE_MS = 5_000

export type CodexHistoryBackfillWorkerResult =
  | CodexSessionBackfillSummary
  | { stopped: true }
  | { deferred: true; reason: 'host-paused' | 'worker-failed' }
  | null

export type CodexHistoryBackfillWorkerClientDeps = {
  inactivityTimeoutMs?: number
  stopGraceMs?: number
  terminateGraceMs?: number
  resolvePaths?: (systemCodexHomePathOverride?: string) => CodexSessionBackfillPaths
  resolveCodexCommand?: () => Promise<string>
  isDistroBlocked?: (codexHomePath: string) => Promise<boolean>
  pauseMessage?: () => string | null
  spawnWorker?: (workerData: CodexHistoryBackfillWorkerInput) => HostedWorkerThread
}

let cachedWorkerEntry: string | URL | null = null

async function resolveBackfillWorkerEntry(): Promise<string | URL> {
  if (cachedWorkerEntry !== null) {
    return cachedWorkerEntry
  }
  const compiled = resolveWorkerThreadEntryPath(
    currentWorkerEntryLayout(__dirname),
    WORKER_FILENAME
  )
  for (const candidate of [compiled, join(dirname(compiled), '..', WORKER_FILENAME)]) {
    try {
      await access(candidate)
      cachedWorkerEntry = candidate
      return candidate
    } catch {
      // Try next compiled layout, then fall back to TS entry in tests.
    }
  }
  cachedWorkerEntry = new URL('./codex-history-backfill-worker-entry.ts', import.meta.url)
  return cachedWorkerEntry
}

function isWorkerReply(value: unknown): value is CodexHistoryBackfillWorkerReply {
  if (!value || typeof value !== 'object' || !('type' in value)) {
    return false
  }
  return value.type === 'progress' || value.type === 'certify-request' || value.type === 'done'
}

function resolveBackfillPathsPure(systemCodexHomePathOverride?: string): CodexSessionBackfillPaths {
  const stateDir = getCodexSessionBackfillStateDirPath()
  return {
    managedSessionsRoot: join(resolveOrcaManagedCodexHomePath(), 'sessions'),
    systemSessionsRoot: join(systemCodexHomePathOverride || getSystemCodexHomePath(), 'sessions'),
    markerPath: join(stateDir, 'backfill-complete.json')
  }
}

export async function runCodexSessionBackfillAndHealInWorker(
  options: CodexSessionBackfillOptions,
  systemCodexHomePathOverride?: string,
  deps: CodexHistoryBackfillWorkerClientDeps = {}
): Promise<CodexHistoryBackfillWorkerResult> {
  const pauseMessage = deps.pauseMessage ?? heavyWorkersPauseMessage
  if (pauseMessage() !== null) {
    return { deferred: true, reason: 'host-paused' }
  }
  if (options.shouldStop?.() === true) {
    return { stopped: true }
  }
  while (hasActiveCodexRolloutDeletionHolds()) {
    const cleared = await waitForCodexRolloutDeletionHoldsToClear()
    if (options.shouldStop?.() === true) {
      return { stopped: true }
    }
    if (!cleared) {
      return { deferred: true, reason: 'worker-failed' }
    }
  }

  const paths = (deps.resolvePaths ?? resolveBackfillPathsPure)(systemCodexHomePathOverride)
  const codexHomePath = dirname(paths.systemSessionsRoot)
  const isWslHome = Boolean(parseWslUncPath(codexHomePath))
  const [codexCommand, wslDistroBlocked, workerEntry] = await Promise.all([
    (deps.resolveCodexCommand ?? resolveCodexCommandForSpawn)(),
    isWslHome
      ? (deps.isDistroBlocked ?? isBackfillDistroBlocked)(codexHomePath)
      : Promise.resolve(false),
    deps.spawnWorker ? Promise.resolve(null) : resolveBackfillWorkerEntry()
  ])

  while (hasActiveCodexRolloutDeletionHolds()) {
    const cleared = await waitForCodexRolloutDeletionHoldsToClear()
    if (options.shouldStop?.() === true) {
      return { stopped: true }
    }
    if (!cleared) {
      return { deferred: true, reason: 'worker-failed' }
    }
  }
  if (options.shouldStop?.() === true) {
    return { stopped: true }
  }
  if (pauseMessage() !== null) {
    return { deferred: true, reason: 'host-paused' }
  }

  const workerData: CodexHistoryBackfillWorkerInput = {
    paths,
    boundedScan: options.boundedScan,
    fullScanRequired: options.fullScanRequired,
    ignoreCompletionMarker: options.ignoreCompletionMarker,
    retainPendingScanDates: options.retainPendingScanDates,
    healInvocation: {
      command: codexCommand,
      args: [...CODEX_SHORT_LIVED_PROBE_APP_SERVER_ARGS],
      cliPath: codexCommand,
      env: { CODEX_HOME: codexHomePath }
    },
    sqliteHomeEnv: isWslHome ? null : (process.env.CODEX_SQLITE_HOME ?? null),
    wslDistroBlocked
  }

  const startMarkerGeneration = captureCodexSessionBackfillMarkerGeneration()
  const inactivityTimeoutMs = deps.inactivityTimeoutMs ?? BACKFILL_WORKER_INACTIVITY_TIMEOUT_MS
  const stopGraceMs = deps.stopGraceMs ?? STOP_GRACE_MS
  const terminateGraceMs = deps.terminateGraceMs ?? TERMINATE_GRACE_MS

  const worker = deps.spawnWorker
    ? deps.spawnWorker(workerData)
    : spawnHeavyWorker(workerEntry!, {
        name: 'orca-codex-history-backfill',
        workerData
      })

  const exited = Promise.withResolvers<void>()
  let stopRequested = false
  let inactivityTimer: ReturnType<typeof setTimeout> | undefined
  let stopGraceTimer: ReturnType<typeof setTimeout> | undefined
  let settleJob: ((result: CodexHistoryBackfillWorkerResult) => void) | null = null

  const requestStop = (): void => {
    if (stopRequested) {
      return
    }
    stopRequested = true
    const stopMsg: CodexHistoryBackfillMainMessage = { type: 'stop' }
    try {
      worker.postMessage(stopMsg)
    } catch {
      // Worker port may already be closed.
    }
    stopGraceTimer = setTimeout(() => {
      settleJob?.({ stopped: true })
    }, stopGraceMs)
    stopGraceTimer.unref()
  }

  const unregisterStopper = registerCodexRolloutDeletionStopper(async () => {
    requestStop()
    await withTimeout(exited.promise, stopGraceMs + terminateGraceMs, undefined)
  })

  try {
    return await new Promise<CodexHistoryBackfillWorkerResult>((resolve) => {
      let settled = false
      const settle = (result: CodexHistoryBackfillWorkerResult): void => {
        if (settled) {
          return
        }
        settled = true
        resolve(result)
      }
      settleJob = settle

      const armInactivityTimer = (): void => {
        if (inactivityTimer !== undefined) {
          clearTimeout(inactivityTimer)
        }
        inactivityTimer = setTimeout(() => {
          console.warn(
            `[codex-session-backfill] History worker timed out after ${inactivityTimeoutMs}ms without progress`
          )
          settle({ deferred: true, reason: 'worker-failed' })
        }, inactivityTimeoutMs)
        inactivityTimer.unref()
      }
      armInactivityTimer()

      const onMessage = (message: unknown): void => {
        if (!isWorkerReply(message)) {
          return
        }
        armInactivityTimer()
        if (message.type === 'progress') {
          if (options.shouldStop?.() === true) {
            requestStop()
          }
          return
        }
        if (message.type === 'certify-request') {
          const allowed =
            !stopRequested &&
            options.shouldStop?.() !== true &&
            options.canWriteCompletionMarker?.() !== false &&
            !hasActiveCodexRolloutDeletionHolds()
          const generationCurrent =
            captureCodexSessionBackfillMarkerGeneration() === startMarkerGeneration
          const reply: CodexHistoryBackfillMainMessage = {
            type: 'certify-reply',
            allowed,
            generationCurrent
          }
          try {
            worker.postMessage(reply)
          } catch {
            // Worker port may already be closed.
          }
          return
        }
        if (message.ok) {
          settle(message.summary)
          return
        }
        console.warn('[codex-session-backfill] History worker failed:', message.error)
        settle(stopRequested ? { stopped: true } : { deferred: true, reason: 'worker-failed' })
      }

      worker.on('message', onMessage)
      worker.once('error', (error: Error) => {
        if (!stopRequested) {
          console.warn('[codex-session-backfill] History worker error:', error)
        }
        settle(stopRequested ? { stopped: true } : { deferred: true, reason: 'worker-failed' })
      })
      worker.once('exit', (code: number) => {
        if (!stopRequested && !settled) {
          console.warn(
            `[codex-session-backfill] History worker exited with code ${code} before replying`
          )
        }
        settle(stopRequested ? { stopped: true } : { deferred: true, reason: 'worker-failed' })
      })
    })
  } finally {
    settleJob = null
    if (inactivityTimer !== undefined) {
      clearTimeout(inactivityTimer)
    }
    if (stopGraceTimer !== undefined) {
      clearTimeout(stopGraceTimer)
    }
    worker.removeAllListeners()
    await withTimeout(
      worker.terminate().catch(() => undefined),
      terminateGraceMs,
      undefined
    )
    unregisterStopper()
    exited.resolve()
  }
}
