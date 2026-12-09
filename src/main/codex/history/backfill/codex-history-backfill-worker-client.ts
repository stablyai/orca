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
  type CodexHistoryBackfillMainMessage,
  type CodexHistoryBackfillWorkerInput
} from './codex-history-backfill-worker-protocol'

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

type WorkerRunOutcome = {
  result: CodexHistoryBackfillWorkerResult
  pendingCommit: {
    summary: CodexSessionBackfillSummary
    commit: CodexSessionBackfillMarkerCommit
  } | null
}

async function waitForDeletionHolds(
  shouldStop?: () => boolean
): Promise<CodexHistoryBackfillWorkerResult | 'ready'> {
  while (hasActiveCodexRolloutDeletionHolds()) {
    const cleared = await waitForCodexRolloutDeletionHoldsToClear()
    if (shouldStop?.() === true) {
      return { stopped: true }
    }
    if (!cleared) {
      return { deferred: true, reason: 'worker-failed' }
    }
  }
  return 'ready'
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
  if (hasActiveCodexRolloutDeletionHolds()) {
    const initialHold = await waitForDeletionHolds(options.shouldStop)
    if (initialHold !== 'ready') {
      return initialHold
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
    const postResolveHold = await waitForDeletionHolds(options.shouldStop)
    if (postResolveHold !== 'ready') {
      return postResolveHold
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
  const worker = deps.spawnWorker
    ? deps.spawnWorker(workerData)
    : spawnHeavyWorker(workerEntry!, { name: 'orca-codex-history-backfill', workerData })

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
    const stopMsg: CodexHistoryBackfillMainMessage = { type: 'stop' }
    try {
      worker.postMessage(stopMsg)
    } catch {
      // Worker port may already be closed.
    }
    stopGraceTimer = setTimeout(() => {
      settleJob?.({ result: stopOutcome, pendingCommit: null })
    }, stopGraceMs)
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
        if (inactivityTimer !== undefined) {
          clearTimeout(inactivityTimer)
        }
        inactivityTimer = setTimeout(() => {
          console.warn(
            `[codex-session-backfill] History worker timed out after ${inactivityTimeoutMs}ms without progress`
          )
          // Signal stop first so the worker's AbortSignal can tear down any active app-server child.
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
          const pendingCommit =
            message.summary && message.markerCommit
              ? { summary: message.summary, commit: message.markerCommit }
              : null
          settle({ result: message.summary, pendingCommit })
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
          console.warn(
            `[codex-session-backfill] History worker exited with code ${code} before replying`
          )
        }
        settle(failResult())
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
    const terminatePromise = worker.terminate().catch(() => 0)
    const terminated = await withTimeoutResult(terminatePromise, terminateGraceMs)
    if (terminated.ok) {
      workerExited = true
    }
    if (workerExited) {
      unregisterStopper()
      exited.resolve(true)
    } else {
      exited.resolve(false)
      void terminatePromise.finally(() => unregisterStopper())
    }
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

export const _internals = {
  clearKnownInternalThreadIdsForTests(): void {
    clearKnownInternalThreadIds()
  }
}
