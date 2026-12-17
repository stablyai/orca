import { readFile } from 'node:fs/promises'
import { exitCausedByDeliveredSignal } from './daemon-child-termination'
import { peekDaemonExitRecord, takeLastDaemonExit } from './daemon-exit-record'
import { getDaemonPidPath } from './daemon-spawner'
import { claimAndUnlinkDaemonPidFile } from './daemon-pid-cleanup'
import {
  endpointIsProvenDead,
  probeSocketConnect,
  type SocketProbeOutcome
} from '../endpoint/publication/daemon-endpoint-probe'
import {
  readDaemonPidRecordAsync,
  sameEndpointIdentity,
  type DaemonPidOwner
} from '../endpoint/identity/daemon-endpoint-incarnation'
import { parseDaemonPidOwner } from '../endpoint/identity/daemon-pid-file-parse'
import {
  inspectDaemonProcessIdentity,
  isNoSuchProcessError
} from '../endpoint/identity/daemon-pid-identity'
import { PROTOCOL_VERSION } from '../protocol/daemon-protocol-version'

const KILL_WAIT_MS = 3_000
const KILL_POLL_MS = 100
// SIGKILL waits for uninterruptible syscalls, so signal delivery alone does not confirm exit.
const SIGKILL_CONFIRM_WAIT_MS = 1_000

/** Only ESRCH proves exit; EPERM (Windows ERROR_ACCESS_DENIED included) or any other error leaves it unconfirmed. */
async function waitForProcessExit(pid: number, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    try {
      process.kill(pid, 0)
    } catch (error) {
      return isNoSuchProcessError(error)
    }
    if (Date.now() >= deadline) {
      return false
    }
    await new Promise((resolve) => setTimeout(resolve, KILL_POLL_MS))
  }
}

/** Inject probe verdicts because non-socket errno differs across platforms (macOS ENOTSOCK, Linux refused). */
export type StaleDaemonKillOptions = {
  /** null means the caller observed no owner before probing. */
  expectedOwner?: DaemonPidOwner | null
  /** A hung authenticated launch requires independent argv and OS start-time evidence. */
  requiredLaunchNonce?: string
  isCanceled?: () => boolean
  maySignal?: () => boolean
  probeEndpoint?: (socketPath: string) => Promise<SocketProbeOutcome>
  /** Invoked once the targeted PID owner is confirmed exited (by our signal or prior death). */
  onOwnerConfirmedAbsent?: () => void
}

export type StaleDaemonKillOutcome = {
  /** Confirmed daemon exit for replacement telemetry. */
  killed: boolean
  /** Daemon absence is unproven; preserve its artifacts and do not fork a competing daemon. */
  liveOwnerSurvived: boolean
}

export async function killStaleDaemon(
  runtimeDir: string,
  socketPath: string,
  tokenPath: string,
  protocolVersion = PROTOCOL_VERSION,
  options?: StaleDaemonKillOptions
): Promise<StaleDaemonKillOutcome> {
  const isCanceled = options?.isCanceled
  const probeEndpoint = options?.probeEndpoint ?? probeSocketConnect
  const pidPath = getDaemonPidPath(runtimeDir, protocolVersion)
  let killedDaemon = false
  let confirmedAbsent = false
  let liveOwnerSurvived = false
  // Capture the inspected owner so cleanup cannot remove a later incarnation's record.
  let record: string | undefined
  let malformedRecord = false
  try {
    record = await readFile(pidPath, 'utf8')
    const parsedPid = parseDaemonPidOwner(record)
    const expected = options?.expectedOwner
    if (
      parsedPid &&
      expected !== undefined &&
      (!expected || !sameEndpointIdentity(expected, parsedPid))
    ) {
      return { killed: false, liveOwnerSurvived: true }
    }
    malformedRecord = parsedPid === null
    const identity = parsedPid
      ? await inspectDaemonProcessIdentity(
          parsedPid.pid,
          socketPath,
          tokenPath,
          parsedPid.startedAtMs,
          parsedPid.launchSocketPath,
          parsedPid.launchTokenPath,
          options?.requiredLaunchNonce
        )
      : 'mismatch'
    if (options?.requiredLaunchNonce !== undefined && identity !== 'match') {
      return { killed: false, liveOwnerSurvived: true }
    }
    if (
      parsedPid &&
      identity === 'unknown' &&
      !endpointIsProvenDead(await probeEndpoint(socketPath))
    ) {
      // Neither failed inspection nor an inconclusive endpoint probe proves the owner gone.
      console.warn(
        '[daemon] Preserving daemon that could not be inspected: reason=identity_probe_failed'
      )
      return { killed: false, liveOwnerSurvived: true }
    }
    if (parsedPid && identity === 'match') {
      const { pid, startedAtMs } = parsedPid
      const recheckIdentity = () =>
        inspectDaemonProcessIdentity(
          pid,
          socketPath,
          tokenPath,
          startedAtMs,
          parsedPid.launchSocketPath,
          parsedPid.launchTokenPath,
          options?.requiredLaunchNonce
        )
      const stillOwned = async (): Promise<boolean> => {
        const current = await readDaemonPidRecordAsync(pidPath)
        // The PID can be recycled during the read without changing the record.
        return (
          current !== null &&
          sameEndpointIdentity(parsedPid, current) &&
          (await recheckIdentity()) === 'match'
        )
      }
      if (!(await stillOwned()) || isCanceled?.() || options?.maySignal?.() === false) {
        return { killed: false, liveOwnerSurvived: true }
      }
      const sentSignals = new Set<NodeJS.Signals>()
      try {
        process.kill(pid, 'SIGTERM')
        sentSignals.add('SIGTERM')
      } catch (error) {
        // Only ESRCH proves absence; other errors must not authorize a competing daemon.
        if (!isNoSuchProcessError(error)) {
          return { killed: false, liveOwnerSurvived: true }
        }
      }
      const abortWithWatchedKillCheck = async (): Promise<StaleDaemonKillOutcome> => {
        // Reconcile any watched exit that arrived during post-SIGTERM rechecks while keeping the ownership guard.
        await new Promise<void>((resolve) => setImmediate(resolve))
        const exitMatch = { pid, launchNonce: parsedPid.launchNonce ?? null, startedAtMs }
        const watchedExit = peekDaemonExitRecord(exitMatch)
        if (watchedExit) {
          options?.onOwnerConfirmedAbsent?.()
          if (exitCausedByDeliveredSignal(watchedExit.code, watchedExit.signal, sentSignals)) {
            takeLastDaemonExit(undefined, exitMatch)
            return { killed: true, liveOwnerSurvived: true }
          }
        }
        return { killed: false, liveOwnerSurvived: true }
      }
      let exited = sentSignals.size === 0
      if (sentSignals.size > 0) {
        exited = await waitForProcessExit(pid, KILL_WAIT_MS)
        if (!exited) {
          // Recheck identity after waiting so PID reuse cannot direct SIGKILL at an unrelated process.
          const recheck = await recheckIdentity()
          if (options?.requiredLaunchNonce !== undefined && recheck !== 'match') {
            return await abortWithWatchedKillCheck()
          }
          if (recheck === 'mismatch') {
            console.warn('[daemon] Skipping SIGKILL for stale daemon: reason=pid_recycled')
            exited = true
          } else if (recheck === 'unknown') {
            // Unknown identity permits reclamation only when the endpoint is proven dead.
            if (endpointIsProvenDead(await probeEndpoint(socketPath))) {
              console.warn('[daemon] Skipping SIGKILL for stale daemon: reason=pid_recycled')
              exited = true
            } else {
              console.warn(
                '[daemon] Preserving daemon that could not be identified: reason=identity_probe_failed'
              )
              return await abortWithWatchedKillCheck()
            }
          } else {
            if (!(await stillOwned()) || isCanceled?.() || options?.maySignal?.() === false) {
              return await abortWithWatchedKillCheck()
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
              const watched = await abortWithWatchedKillCheck()
              if (watched.killed) {
                return watched
              }
              console.warn('[daemon] Daemon survived SIGKILL: reason=unconfirmed_exit')
            }
          }
        }
      }
      confirmedAbsent = exited
      if (confirmedAbsent) {
        options?.onOwnerConfirmedAbsent?.()
      }
      let causedBySignal = sentSignals.size > 0 && exited
      if (causedBySignal) {
        // Let any already-reaped local child 'exit' callback run so zombie crashes aren't mistaken for kills.
        await new Promise<void>((resolve) => setImmediate(resolve))
        const exitMatch = {
          pid,
          launchNonce: parsedPid.launchNonce ?? null,
          startedAtMs
        }
        const watchedExit = peekDaemonExitRecord(exitMatch)
        if (watchedExit) {
          causedBySignal = exitCausedByDeliveredSignal(
            watchedExit.code,
            watchedExit.signal,
            sentSignals
          )
          if (causedBySignal) {
            takeLastDaemonExit(undefined, exitMatch)
          }
        }
      }
      killedDaemon = causedBySignal
      // Unconfirmed exit preserves ownership to prevent a competing replacement.
      liveOwnerSurvived = liveOwnerSurvived || !exited
    }
  } catch {
    if (options?.requiredLaunchNonce !== undefined) {
      return { killed: false, liveOwnerSurvived: true }
    }
    // Preserve endpoint probing below when the PID record cannot be inspected.
  }

  if (liveOwnerSurvived) {
    // Keep the exclusive PID claim when shutdown cannot establish absence.
    return { killed: killedDaemon, liveOwnerSurvived }
  }

  // Fence removal to the inspected record so a concurrent replacement keeps its ownership.
  const matches = (content: string): boolean => content === record && !isCanceled?.()
  if (record !== undefined && !malformedRecord) {
    await claimAndUnlinkDaemonPidFile(pidPath, matches)
  }

  // Only publishers replace dead endpoints; this probe is advisory and never removes another daemon's name.
  const endpointOutcome = await probeEndpoint(socketPath)
  // Without a confirmed process exit an inconclusive probe still leaves a possible live owner.
  if (endpointOutcome === 'connected' || (!confirmedAbsent && endpointOutcome === 'unknown')) {
    return { killed: killedDaemon, liveOwnerSurvived: true }
  }
  if (malformedRecord && endpointIsProvenDead(endpointOutcome)) {
    // A publishing daemon's record is empty until written, so reclaim malformed records only once its endpoint is dead.
    await claimAndUnlinkDaemonPidFile(pidPath, matches)
  }
  return { killed: killedDaemon, liveOwnerSurvived }
}
