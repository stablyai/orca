import { setTimeout as delay } from 'node:timers/promises'
import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'
import { resolveCodexCommand } from '../../../codex-cli/command'
import type { CodexBackfillRecoveryChild } from './codex-state-db-backfill-recovery-process'
import {
  spawnCodexAppServerProcess,
  type CodexAppServerSpawn
} from '../../app-server/codex-app-server-process-tree-kill'
import {
  spawnCodexBackfillRecoveryProcess,
  stopCodexBackfillRecoveryProcess
} from './codex-state-db-backfill-recovery-process'
import {
  isBackfillDistroBlocked,
  noteBackfillChildDied,
  readBackfillDistroState,
  type BackfillDistroState
} from './codex-backfill-wsl-gate'
import { withCodexBackfillSupervisorLock } from './codex-state-db-backfill-supervisor-lock'
import { wslDistroForPath } from '../../../wsl/filesystem/wsl-unc-access-gate'
import { initialBackfillRecoveryOutcome } from './codex-state-db-backfill-recovery-decision'
import {
  forgetCodexStateDbBackfillRead,
  readCodexStateDbBackfillOffMain,
  readCodexStateDbBackfillPendingStateOffMain,
  readCodexStateDbBackfillStatusOffMain,
  type CodexStateDbBackfillPendingRead,
  type CodexStateDbBackfillPollStatus
} from './codex-state-db-off-main'

const RECOVERY_POLL_INTERVAL_MS = 5_000
const RECOVERY_RETRY_DELAY_MS = 2_000
const RECOVERY_MAX_COORDINATOR_FAILURES = 5
const RECOVERY_MAX_SPAWNS = 5
const RECOVERY_MAX_TOTAL_MS = 60 * 60_000

export type CodexStateDbBackfillRecoverySummary = {
  outcome: 'completed' | 'already-complete' | 'not-needed' | 'unreadable' | 'stopped' | 'gave-up'
  spawnCount: number
}

type RecoveryDependencies = {
  spawnProcess: CodexAppServerSpawn
  resolveCommand: () => string
  // Both read on the SQLite reader worker; a WSL home's reads cross 9P.
  readBackfill: (codexHomePath: string) => Promise<CodexStateDbBackfillPendingRead>
  readStatus: (
    codexHomePath: string,
    signal: AbortSignal
  ) => Promise<CodexStateDbBackfillPollStatus>
  now: () => number
  sleep: (ms: number, signal: AbortSignal) => Promise<void>
  terminate: (child: CodexBackfillRecoveryChild, supervised: boolean) => Promise<void>
  distroState: (codexHomePath: string) => Promise<BackfillDistroState>
}

const defaultDependencies: RecoveryDependencies = {
  spawnProcess: spawnCodexAppServerProcess,
  resolveCommand: resolveCodexCommand,
  // Fresh: a cached answer up to a minute old must not decide whether to spawn.
  readBackfill: (codexHomePath) => readCodexStateDbBackfillOffMain(codexHomePath, { fresh: true }),
  readStatus: readCodexStateDbBackfillStatusOffMain,
  now: Date.now,
  sleep: async (ms, signal) => await delay(ms, undefined, { signal }),
  terminate: stopCodexBackfillRecoveryProcess,
  distroState: readBackfillDistroState
}

function finish(
  outcome: CodexStateDbBackfillRecoverySummary['outcome'],
  spawnCount: number
): CodexStateDbBackfillRecoverySummary {
  return { outcome, spawnCount }
}

/** Keep an app-server claimant alive so Codex can finish its own backfill. */
export async function runCodexStateDbBackfillRecovery(
  codexHomePath: string,
  signal: AbortSignal,
  dependenciesOverride: Partial<RecoveryDependencies> = {},
  allowAppServer?: () => boolean
): Promise<CodexStateDbBackfillRecoverySummary> {
  const dependencies = { ...defaultDependencies, ...dependenciesOverride }
  // A blocked distro ends as 'stopped'; a later poll restarts recovery once the distro runs.
  if ((await dependencies.distroState(codexHomePath)) !== 'running') {
    return finish('stopped', 0)
  }
  const initialOutcome = initialBackfillRecoveryOutcome(
    await dependencies.readBackfill(codexHomePath)
  )
  if (initialOutcome) {
    return finish(initialOutcome, 0)
  }

  const deadline = dependencies.now() + RECOVERY_MAX_TOTAL_MS
  let spawnCount = 0
  while (!signal.aborted && dependencies.now() < deadline && spawnCount < RECOVERY_MAX_SPAWNS) {
    if (
      (await dependencies.distroState(codexHomePath)) !== 'running' ||
      signal.aborted ||
      allowAppServer?.() === false
    ) {
      return finish('stopped', spawnCount)
    }
    const { child, supervised } = spawnCodexBackfillRecoveryProcess(
      codexHomePath,
      dependencies.spawnProcess,
      dependencies.resolveCommand
    )
    let terminating = false
    const terminate = (): Promise<void> => {
      terminating = true
      return dependencies.terminate(child, supervised)
    }
    spawnCount += 1
    let childDown = false
    const onChildDown = (): void => {
      if (!childDown && !terminating) {
        noteBackfillChildDied(codexHomePath)
      }
      childDown = true
    }
    child.once('error', onChildDown)
    child.once('exit', onChildDown)

    try {
      while (!childDown && !signal.aborted && dependencies.now() < deadline) {
        await dependencies.sleep(RECOVERY_POLL_INTERVAL_MS, signal)
        const distroState = await dependencies.distroState(codexHomePath)
        if (distroState === 'stopped') {
          await terminate()
          return finish('stopped', spawnCount)
        }
        // A child that died during the waits is re-gated before any respawn; unverifiable reads nothing.
        if (childDown || distroState === 'unverifiable') {
          continue
        }
        // A worker 'no-answer' (busy 9P) says nothing of the index: keep the child, poll again.
        const status = await dependencies.readStatus(codexHomePath, signal)
        if (status.kind === 'complete' || status.kind === 'unreadable') {
          await terminate()
          return finish(status.kind === 'complete' ? 'completed' : 'unreadable', spawnCount)
        }
      }
    } catch (error) {
      if (!signal.aborted) {
        await terminate()
        throw error
      }
    }

    if (signal.aborted) {
      await terminate()
      return finish('stopped', spawnCount)
    }
    if (!childDown) {
      await terminate()
      return finish('gave-up', spawnCount)
    }
    if (spawnCount >= RECOVERY_MAX_SPAWNS) {
      return finish('gave-up', spawnCount)
    }
    try {
      await dependencies.sleep(RECOVERY_RETRY_DELAY_MS, signal)
    } catch {
      return finish('stopped', spawnCount)
    }
  }
  return finish(signal.aborted ? 'stopped' : 'gave-up', spawnCount)
}

type ActiveRecovery = {
  controller: AbortController
  ready: Promise<void>
  task: Promise<CodexStateDbBackfillRecoverySummary | null>
}

const activeRecoveries = new Map<string, ActiveRecovery>()
const coordinatorFailureCounts = new Map<string, number>()
const gaveUpRecoveryKeys = new Set<string>()
let stopping = false

type RecoveryCoordinatorDependencies = {
  allowAppServer?: () => boolean
  isPending: (codexHomePath: string) => Promise<boolean>
  run: typeof runCodexStateDbBackfillRecovery
  withLock: typeof withCodexBackfillSupervisorLock
  isDistroBlocked: (codexHomePath: string) => Promise<boolean>
}

const defaultCoordinatorDependencies: RecoveryCoordinatorDependencies = {
  isPending: async (codexHomePath) =>
    (await readCodexStateDbBackfillPendingStateOffMain(codexHomePath)) === 'pending',
  run: runCodexStateDbBackfillRecovery,
  withLock: withCodexBackfillSupervisorLock,
  isDistroBlocked: isBackfillDistroBlocked
}

function settleRecoveryEntry(
  codexHomePath: string,
  key: string,
  task: ActiveRecovery['task'],
  summary: CodexStateDbBackfillRecoverySummary | null
): void {
  if (activeRecoveries.get(key)?.task !== task) {
    return
  }
  // Recovery may have completed the index; the next pending check must not reuse an old read.
  forgetCodexStateDbBackfillRead(codexHomePath)
  if (summary?.outcome === 'gave-up') {
    coordinatorFailureCounts.delete(key)
    gaveUpRecoveryKeys.add(key)
    console.warn(
      `[codex-state-db-backfill] Codex session index rebuild gave up for ${key}; a codex wrapper on PATH that sets CODEX_HOME can cause this`
    )
    return
  }
  if (summary === null) {
    const failureCount = (coordinatorFailureCounts.get(key) ?? 0) + 1
    if (failureCount >= RECOVERY_MAX_COORDINATOR_FAILURES) {
      coordinatorFailureCounts.delete(key)
      return
    }
    coordinatorFailureCounts.set(key, failureCount)
  } else {
    coordinatorFailureCounts.delete(key)
  }
  activeRecoveries.delete(key)
}

/** A WSL home is gated first; the pending read then runs on the SQLite reader worker. */
async function admitRecovery(
  codexHomePath: string,
  dependencies: RecoveryCoordinatorDependencies
): Promise<ActiveRecovery | null> {
  const key = normalizeRuntimePathForComparison(codexHomePath)
  if (activeRecoveries.has(key) || stopping) {
    return activeRecoveries.get(key) ?? null
  }
  if (wslDistroForPath(codexHomePath) && (await dependencies.isDistroBlocked(codexHomePath))) {
    return null
  }
  if (activeRecoveries.has(key) || stopping) {
    return activeRecoveries.get(key) ?? null
  }
  const pending = await dependencies.isPending(codexHomePath)
  // The read awaited: another caller may have registered, or shutdown begun, meanwhile.
  if (activeRecoveries.has(key) || stopping) {
    return activeRecoveries.get(key) ?? null
  }
  if (!pending) {
    coordinatorFailureCounts.delete(key)
    return null
  }
  if (dependencies.allowAppServer?.() === false) {
    return null
  }
  const controller = new AbortController()
  let markReady!: () => void
  const ready = new Promise<void>((resolve) => (markReady = resolve))
  const task = dependencies
    .withLock(codexHomePath, controller.signal, async () => {
      // The live app-server runs with Codex's plugin startup enabled.
      if (dependencies.allowAppServer?.() === false) {
        return finish('stopped', 0)
      }
      console.info(`[codex-state-db-backfill] supervising Codex index at ${codexHomePath}`)
      markReady()
      return await dependencies.run(
        codexHomePath,
        controller.signal,
        undefined,
        dependencies.allowAppServer
      )
    })
    .catch((error: unknown) => {
      if (!controller.signal.aborted) {
        console.warn('[codex-state-db-backfill] recovery supervisor stopped:', error)
      }
      return null
    })
  void task.finally(markReady)
  const entry = { controller, ready, task }
  activeRecoveries.set(key, entry)
  void task.then((summary) => {
    settleRecoveryEntry(codexHomePath, key, task, summary)
  })
  return entry
}

export async function startCodexStateDbBackfillRecoveryInBackground(
  codexHomePath: string,
  dependenciesOverride: Partial<RecoveryCoordinatorDependencies> = {}
): Promise<CodexStateDbBackfillRecoverySummary | null> {
  const entry = await admitRecovery(codexHomePath, {
    ...defaultCoordinatorDependencies,
    ...dependenciesOverride
  })
  return (await entry?.task) ?? null
}

export function hasCodexStateDbBackfillRecoveryGivenUp(codexHomePath: string): boolean {
  return gaveUpRecoveryKeys.has(normalizeRuntimePathForComparison(codexHomePath))
}

/** Wait for owner arbitration; indexing continues in the background. */
export async function ensureCodexStateDbBackfillRecoveryStarted(
  codexHomePath: string
): Promise<void> {
  await (
    await admitRecovery(codexHomePath, defaultCoordinatorDependencies)
  )?.ready
}

export async function stopCodexStateDbBackfillRecoveries(): Promise<void> {
  stopping = true
  const recoveries = [...activeRecoveries.values()]
  for (const recovery of recoveries) {
    recovery.controller.abort()
  }
  await Promise.allSettled(recoveries.map(({ task }) => task))
}

export const _internals = {
  resetForTests(): void {
    stopping = false
    activeRecoveries.clear()
    coordinatorFailureCounts.clear()
    gaveUpRecoveryKeys.clear()
  }
}
