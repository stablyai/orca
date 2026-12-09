import { dirname } from 'node:path'
import {
  getAppEnvironment,
  hasAppEnvironment
} from '../../../../shared/app-lifecycle/app-environment'
import { withTimeoutResult } from '../../../../shared/concurrency/promise-timeout-fallback'
import { parseWslUncPath } from '../../../../shared/file-access/wsl-paths'
import { CODEX_SHORT_LIVED_PROBE_APP_SERVER_ARGS } from '../../../codex-cli/codex-read-only-app-server-args'
import { resolveCodexCommandForSpawn } from '../../../codex-cli/command'
import {
  heavyWorkersPauseMessage,
  spawnHeavyWorker
} from '../../../utility-worker-host/heavy-worker-spawn'
import type { HostedWorkerThread } from '../../../utility-worker-host/utility-worker-host-protocol'
import { isBackfillDistroBlocked } from '../index/codex-backfill-wsl-gate'
import {
  hasActiveCodexRolloutDeletionHolds,
  registerCodexRolloutDeletionStopper,
  waitForCodexRolloutDeletionHoldsToClear
} from '../rollouts/codex-rollout-deletion-guard'
import { captureCodexSessionBackfillMarkerGeneration } from './codex-session-backfill-marker'
import type {
  CodexSessionBackfillMarkerCommit,
  CodexSessionBackfillOptions,
  CodexSessionBackfillPaths,
  CodexSessionBackfillSummary
} from './codex-session-backfill-types'
import {
  clearKnownInternalThreadIds,
  commitCodexSessionBackfillMarkerAsync,
  getKnownInternalThreadIdsSnapshot,
  isWorkerReply,
  mergeKnownInternalThreadIds,
  resolveBackfillPathsPure,
  resolveBackfillWorkerEntry,
  type CodexHistoryBackfillWorkerInput
} from './codex-history-backfill-worker-protocol'

const BACKFILL_WORKER_INACTIVITY_TIMEOUT_MS = 3 * 60_000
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
type WorkerRunOutcome = {
  result: CodexHistoryBackfillWorkerResult
  pendingCommit: {
    summary: CodexSessionBackfillSummary
    commit: CodexSessionBackfillMarkerCommit
  } | null
}

async function checkAdmission(
  options: CodexSessionBackfillOptions,
  pauseMessage: () => string | null
): Promise<CodexHistoryBackfillWorkerResult | 'ready'> {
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
  return pauseMessage() !== null ? { deferred: true, reason: 'host-paused' } : 'ready'
}

export async function runCodexSessionBackfillAndHealInWorker(
  options: CodexSessionBackfillOptions,
  systemCodexHomePathOverride?: string,
  deps: CodexHistoryBackfillWorkerClientDeps = {}
): Promise<CodexHistoryBackfillWorkerResult> {
  const pauseMessage = deps.pauseMessage ?? heavyWorkersPauseMessage
  const initialGate = await checkAdmission(options, pauseMessage)
  if (initialGate !== 'ready') {
    return initialGate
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
    const holdGate = await checkAdmission(options, pauseMessage)
    if (holdGate !== 'ready') {
      return holdGate
    }
  }
  if (options.shouldStop?.() === true || pauseMessage() !== null) {
    return options.shouldStop?.() === true
      ? { stopped: true }
      : { deferred: true, reason: 'host-paused' }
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
    wslDistroBlocked,
    appEnv: hasAppEnvironment()
      ? {
          isPackaged: getAppEnvironment().isPackaged(),
          appPath: getAppEnvironment().getAppPath(),
          userDataPath: getAppEnvironment().getPath('userData')
        }
      : null,
    knownInternalThreadIds: getKnownInternalThreadIdsSnapshot()
  }

  const startMarkerGeneration = captureCodexSessionBackfillMarkerGeneration()
  const inactivityTimeoutMs = deps.inactivityTimeoutMs ?? BACKFILL_WORKER_INACTIVITY_TIMEOUT_MS
  const stopGraceMs = deps.stopGraceMs ?? STOP_GRACE_MS
  const terminateGraceMs = deps.terminateGraceMs ?? TERMINATE_GRACE_MS
  const worker =
    deps.spawnWorker?.(workerData) ??
    spawnHeavyWorker(workerEntry!, { name: 'orca-codex-history-backfill', workerData })
  const exited = Promise.withResolvers<boolean>()
  let workerExited = false
  let stopRequested = false
  let stopOutcome: CodexHistoryBackfillWorkerResult = { stopped: true }
  let inactivityTimer: ReturnType<typeof setTimeout> | undefined
  let stopGraceTimer: ReturnType<typeof setTimeout> | undefined
  let settleJob: ((outcome: WorkerRunOutcome) => void) | null = null
  const requestStop = (resultOverride?: CodexHistoryBackfillWorkerResult): void => {
    if (resultOverride !== undefined && !stopRequested) {
      stopOutcome = resultOverride
    }
    if (stopRequested) {
      return
    }
    stopRequested = true
    try {
      worker.postMessage({ type: 'stop' })
    } catch {}
    stopGraceTimer = setTimeout(
      () => settleJob?.({ result: stopOutcome, pendingCommit: null }),
      stopGraceMs
    )
    stopGraceTimer.unref()
  }
  const unregisterStopper = registerCodexRolloutDeletionStopper(async () => {
    requestStop()
    const exitResult = await withTimeoutResult(exited.promise, stopGraceMs + terminateGraceMs)
    if (!exitResult.ok || exitResult.value !== true) {
      throw new Error('Codex history backfill worker did not exit before deletion hold')
    }
  })

  let outcome: WorkerRunOutcome
  try {
    outcome = await new Promise<WorkerRunOutcome>((resolve) => {
      let settled = false
      const settle = (value: WorkerRunOutcome): void => {
        if (!settled) {
          settled = true
          resolve(value)
        }
      }
      settleJob = settle
      const armInactivityTimer = (): void => {
        clearTimeout(inactivityTimer)
        inactivityTimer = setTimeout(() => {
          console.warn(
            `[codex-session-backfill] History worker timed out after ${inactivityTimeoutMs}ms without progress`
          )
          requestStop({ deferred: true, reason: 'worker-failed' })
        }, inactivityTimeoutMs)
        inactivityTimer.unref()
      }
      armInactivityTimer()
      const failResult = (): WorkerRunOutcome => ({
        result: stopRequested ? stopOutcome : { deferred: true, reason: 'worker-failed' },
        pendingCommit: null
      })

      worker.on('message', (message: unknown) => {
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
        mergeKnownInternalThreadIds(message.discoveredInternalThreadIds)
        if (message.ok) {
          settle({
            result: message.summary,
            pendingCommit:
              message.summary && message.markerCommit
                ? { summary: message.summary, commit: message.markerCommit }
                : null
          })
          return
        }
        console.warn('[codex-session-backfill] History worker failed:', message.error)
        settle(failResult())
      })
      worker.once('error', (error: Error) => {
        if (!stopRequested) {
          console.warn('[codex-session-backfill] History worker error:', error)
        }
        settle(failResult())
      })
      worker.once('exit', (code: number) => {
        workerExited = true
        if (!stopRequested && !settled) {
          console.warn(`[codex-session-backfill] History worker exited (${code}) before replying`)
        }
        settle(failResult())
      })
    })
  } finally {
    settleJob = null
    clearTimeout(inactivityTimer)
    clearTimeout(stopGraceTimer)
    worker.removeAllListeners()
    const terminatePromise = worker.terminate().catch(() => 0)
    workerExited ||= (await withTimeoutResult(terminatePromise, terminateGraceMs)).ok
    if (workerExited) {
      unregisterStopper()
    } else {
      void terminatePromise.finally(() => unregisterStopper())
    }
    exited.resolve(workerExited)
  }

  if (
    outcome.pendingCommit &&
    !stopRequested &&
    options.shouldStop?.() !== true &&
    options.canWriteCompletionMarker?.() !== false &&
    !hasActiveCodexRolloutDeletionHolds()
  ) {
    const { summary, commit } = outcome.pendingCommit
    await commitCodexSessionBackfillMarkerAsync(
      paths.markerPath,
      paths.systemSessionsRoot,
      summary,
      startMarkerGeneration,
      commit
    )

  }
  return outcome.result
}

export const _internals = { clearKnownInternalThreadIdsForTests: clearKnownInternalThreadIds }
