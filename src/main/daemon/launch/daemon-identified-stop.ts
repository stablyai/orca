import {
  readDaemonPidRecordAsync,
  sameEndpointIdentity,
  type DaemonPidOwner
} from '../endpoint/identity/daemon-endpoint-incarnation'
import {
  isNoSuchProcessError,
  type inspectDaemonProcessIdentity
} from '../endpoint/identity/daemon-pid-identity'
import { dirname } from 'node:path'
import { removeBunDaemonRun } from './bun-daemon-run-record'
import { exitCausedByDeliveredSignal } from './daemon-child-termination'
import { safeCallback } from './daemon-cleanup-probes'
import { peekDaemonExitRecord, takeLastDaemonExit } from './daemon-exit-record'
import { waitForProcessExit } from './daemon-guard-liveness'

export const KILL_WAIT_MS = 3_000
// SIGKILL waits for uninterruptible syscalls, so signal delivery alone does not confirm exit.
const SIGKILL_CONFIRM_WAIT_MS = 1_000

export function isPidExited(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return false
  } catch (error) {
    return isNoSuchProcessError(error)
  }
}

type OwnerAbsence = {
  /** Whether anyone asked to hear about the owner's absence. */
  isWatched: boolean
  notify: () => void
  notifyIfExited: (pid: number | undefined) => void
}

/** Reports the owner's absence at most once. */
export function trackOwnerAbsence(onConfirmed: (() => void) | undefined): OwnerAbsence {
  let notified = false
  const notify = (): void => {
    if (!notified) {
      notified = true
      safeCallback(onConfirmed)
    }
  }
  return {
    isWatched: onConfirmed !== undefined,
    notify,
    notifyIfExited: (pid) => {
      if (pid !== undefined && onConfirmed && !notified && isPidExited(pid)) {
        notify()
      }
    }
  }
}

type IdentifiedDaemon = {
  /** The owner whose process matched the PID record at `pidPath`. */
  owner: DaemonPidOwner
  pidPath: string
  inspect: () => ReturnType<typeof inspectDaemonProcessIdentity>
  absence: OwnerAbsence
}

type IdentifiedStopOptions = {
  isCanceled?: () => boolean
  maySignal?: () => boolean
  requiredLaunchNonce?: string
}

export type IdentifiedStopOutcome =
  /** Signals were sent as far as identity allowed; `killed` means one of them caused the exit. */
  | { kind: 'signalled'; exited: boolean; killed: boolean }
  /** Ownership became doubtful, so the daemon's artifacts must stay. */
  | { kind: 'preserve'; killed: boolean; observedLiveOwner?: DaemonPidOwner }

/** SIGTERM, then SIGKILL, re-proving before each that the PID still belongs to the daemon. */
export async function stopIdentifiedDaemon(
  { owner, pidPath, inspect, absence }: IdentifiedDaemon,
  options: IdentifiedStopOptions
): Promise<IdentifiedStopOutcome> {
  const { pid } = owner
  const warn = (message: string): void => safeCallback(() => console.warn(message))
  const sentSignals = new Set<NodeJS.Signals>()
  let observedLiveOwner: DaemonPidOwner | undefined

  const checkStillOwned = async (): Promise<'owned' | 'absent' | 'unverified'> => {
    const current = await readDaemonPidRecordAsync(pidPath)
    if (current === null || !sameEndpointIdentity(owner, current)) {
      if (absence.isWatched && current !== null && !isPidExited(current.pid)) {
        observedLiveOwner = current
      }
      return absence.isWatched && isPidExited(pid) ? 'absent' : 'unverified'
    }
    const recheck = await inspect()
    return recheck === 'match' ? 'owned' : recheck === 'mismatch' ? 'absent' : 'unverified'
  }
  const mayNotSignal = (): boolean => options.isCanceled?.() || options.maySignal?.() === false

  const exitMatch = {
    pid,
    launchNonce: owner.launchNonce ?? null,
    startedAtMs: owner.startedAtMs
  }
  const readWatchedExit = async (): Promise<ReturnType<typeof peekDaemonExitRecord>> => {
    // Let any already-reaped local child 'exit' callback run so zombie crashes aren't mistaken for kills.
    await new Promise<void>((resolve) => setImmediate(resolve))
    return peekDaemonExitRecord(exitMatch)
  }
  const claimExitCausedByUs = (
    watchedExit: NonNullable<ReturnType<typeof peekDaemonExitRecord>>
  ): boolean => {
    const causedByUs = exitCausedByDeliveredSignal(
      watchedExit.code,
      watchedExit.signal,
      sentSignals
    )
    if (causedByUs) {
      takeLastDaemonExit(undefined, exitMatch)
    }
    return causedByUs
  }
  /** Reconciles any watched exit that arrived during post-SIGTERM rechecks while keeping the ownership guard. */
  const preserveAfterSignal = async (): Promise<IdentifiedStopOutcome> => {
    const watchedExit = await readWatchedExit()
    if (!watchedExit) {
      absence.notifyIfExited(pid)
      return { kind: 'preserve', killed: false, observedLiveOwner }
    }
    absence.notify()
    return { kind: 'preserve', killed: claimExitCausedByUs(watchedExit), observedLiveOwner }
  }

  const ownership = await checkStillOwned()
  if (ownership !== 'owned' || mayNotSignal()) {
    if (ownership === 'absent') {
      absence.notify()
    } else {
      absence.notifyIfExited(pid)
    }
    return { kind: 'preserve', killed: false, observedLiveOwner }
  }
  // Windows ends it at once, so it cannot say itself that this was no crash.
  await removeBunDaemonRun(dirname(pidPath), owner.launchNonce ?? null)
  try {
    process.kill(pid, 'SIGTERM')
    sentSignals.add('SIGTERM')
  } catch (error) {
    // Only ESRCH proves absence; other errors must not authorize a competing daemon.
    if (!isNoSuchProcessError(error)) {
      return { kind: 'preserve', killed: false }
    }
    absence.notify()
    return { kind: 'signalled', exited: true, killed: false }
  }

  let exited = await waitForProcessExit(pid, KILL_WAIT_MS)
  if (!exited) {
    // Recheck identity after waiting so PID reuse cannot direct SIGKILL at an unrelated process.
    const recheck = await inspect()
    if (options.requiredLaunchNonce !== undefined && recheck !== 'match') {
      if (recheck === 'mismatch') {
        absence.notify()
      }
      return preserveAfterSignal()
    }
    if (recheck === 'unknown') {
      // Unknown identity never proves exit, even if the socket is already missing.
      warn('[daemon] Preserving daemon that could not be identified: reason=identity_probe_failed')
      return preserveAfterSignal()
    }
    if (recheck === 'mismatch') {
      warn('[daemon] Skipping SIGKILL for stale daemon: reason=pid_recycled')
      exited = true
    } else {
      const ownershipBeforeKill = await checkStillOwned()
      if (ownershipBeforeKill !== 'owned' || mayNotSignal()) {
        if (ownershipBeforeKill === 'absent') {
          absence.notify()
        }
        return preserveAfterSignal()
      }
      try {
        process.kill(pid, 'SIGKILL')
        sentSignals.add('SIGKILL')
      } catch (error) {
        exited = isNoSuchProcessError(error)
      }
      // A process in an uninterruptible syscall may survive SIGKILL until the syscall returns.
      exited = exited || (await waitForProcessExit(pid, SIGKILL_CONFIRM_WAIT_MS))
      if (!exited) {
        const preserved = await preserveAfterSignal()
        if (preserved.killed) {
          return preserved
        }
        warn('[daemon] Daemon survived SIGKILL: reason=unconfirmed_exit')
        return { kind: 'signalled', exited: false, killed: false }
      }
    }
  }
  absence.notify()
  const watchedExit = await readWatchedExit()
  return {
    kind: 'signalled',
    exited: true,
    killed: watchedExit ? claimExitCausedByUs(watchedExit) : true
  }
}
