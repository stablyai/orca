import { readFile } from 'node:fs/promises'
import { exitCausedByDeliveredSignal } from './daemon-child-termination'
import { safeCallback } from './daemon-cleanup-probes'
import { inspectGuardOwnerLiveness } from './daemon-guard-liveness'
import { peekDaemonExitRecord, takeLastDaemonExit } from './daemon-exit-record'
import { getDaemonPidPath } from './daemon-spawner'
import { claimAndUnlinkDaemonPidFile } from './daemon-pid-cleanup'
import * as probe from '../endpoint/publication/daemon-endpoint-probe'
import * as incarnation from '../endpoint/identity/daemon-endpoint-incarnation'
import { parseDaemonPidOwner } from '../endpoint/identity/daemon-pid-file-parse'
import * as pidIdentity from '../endpoint/identity/daemon-pid-identity'
import { hasErrorCode } from '../endpoint/identity/daemon-process-inspection'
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
      return pidIdentity.isNoSuchProcessError(error)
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
  expectedOwner?: incarnation.DaemonPidOwner | null
  /** A hung authenticated launch requires independent argv and OS start-time evidence. */
  requiredLaunchNonce?: string
  isCanceled?: () => boolean
  maySignal?: () => boolean
  probeEndpoint?: (socketPath: string) => Promise<probe.SocketProbeOutcome>
  /** Invoked once the targeted PID owner is confirmed exited (by our signal or prior death). */
  onOwnerConfirmedAbsent?: () => void
}

export type StaleDaemonKillOutcome = {
  /** Confirmed daemon exit for replacement telemetry. */
  killed: boolean
  /** Daemon absence is unproven; preserve its artifacts and do not fork a competing daemon. */
  liveOwnerSurvived: boolean
  /** Still-live PID owner discovered on mismatch so callers can guard it if pidPath later vanishes. */
  observedLiveOwner?: incarnation.DaemonPidOwner
}

export async function killStaleDaemon(
  runtimeDir: string,
  socketPath: string,
  tokenPath: string,
  protocolVersion = PROTOCOL_VERSION,
  options?: StaleDaemonKillOptions
): Promise<StaleDaemonKillOutcome> {
  const isCanceled = options?.isCanceled
  const probeEndpoint = options?.probeEndpoint ?? probe.probeSocketConnect
  const pidPath = getDaemonPidPath(runtimeDir, protocolVersion)
  const warn = (message: string): void => safeCallback(() => console.warn(message))
  const survived = (killed = false, observedLiveOwner?: incarnation.DaemonPidOwner) =>
    observedLiveOwner
      ? { killed, liveOwnerSurvived: true, observedLiveOwner }
      : { killed, liveOwnerSurvived: true }
  const isPidExited = (pid: number): boolean => {
    try {
      process.kill(pid, 0)
      return false
    } catch (error) {
      return pidIdentity.isNoSuchProcessError(error)
    }
  }
  let ownerAbsenceNotified = false
  const notifyOwnerAbsent = (): void => {
    if (!ownerAbsenceNotified) {
      ownerAbsenceNotified = true
      safeCallback(options?.onOwnerConfirmedAbsent)
    }
  }
  const notifyOwnerAbsentIfExited = (pid: number | undefined): void => {
    if (
      pid !== undefined &&
      options?.onOwnerConfirmedAbsent &&
      !ownerAbsenceNotified &&
      isPidExited(pid)
    ) {
      notifyOwnerAbsent()
    }
  }
  const expected = options?.expectedOwner
  // An owner that cannot be identified blocks only while something may still serve the endpoint.
  const unprovableOwnerBlocks = async (): Promise<boolean> =>
    !probe.endpointIsProvenDead(await probeEndpoint(socketPath))
  const mustPreserveMissingOrTorn = async (forceGuard: boolean, tornRecord: boolean) => {
    // A signal-live PID may be an unrelated process, so judge the expected owner by its identity.
    const liveness = expected
      ? await inspectGuardOwnerLiveness(expected, socketPath, tokenPath)
      : 'exited'
    if (expected && liveness === 'exited') {
      notifyOwnerAbsent()
    }
    return (
      forceGuard ||
      liveness === 'live' ||
      (liveness === 'unverifiable' && (await unprovableOwnerBlocks())) ||
      (options?.requiredLaunchNonce !== undefined && (tornRecord || !expected))
    )
  }
  const inspectOwner = (owner: NonNullable<ReturnType<typeof parseDaemonPidOwner>>) =>
    pidIdentity.inspectDaemonProcessIdentity(
      owner.pid,
      socketPath,
      tokenPath,
      owner.startedAtMs,
      owner.launchSocketPath,
      owner.launchTokenPath,
      options?.requiredLaunchNonce,
      owner.launchNonce ?? undefined
    )
  let killedDaemon = false
  let confirmedAbsent = false
  let liveOwnerSurvived = false
  // Capture the inspected owner so cleanup cannot remove a later incarnation's record.
  let record: string | undefined
  let malformedRecord = false
  try {
    record = await readFile(pidPath, 'utf8')
  } catch (error) {
    if (await mustPreserveMissingOrTorn(!hasErrorCode(error, 'ENOENT'), false)) {
      return survived()
    }
  }
  if (record !== undefined) {
    try {
      const parsedPid = parseDaemonPidOwner(record)
      if (
        parsedPid &&
        expected !== undefined &&
        (!expected || !incarnation.sameEndpointIdentity(expected, parsedPid))
      ) {
        notifyOwnerAbsentIfExited(expected?.pid)
        return survived(
          false,
          options?.onOwnerConfirmedAbsent && !isPidExited(parsedPid.pid) ? parsedPid : undefined
        )
      }
      malformedRecord = parsedPid === null
      if (malformedRecord && expected && (await mustPreserveMissingOrTorn(false, true))) {
        return survived()
      }
      const identity = parsedPid ? await inspectOwner(parsedPid) : 'mismatch'
      if (parsedPid && identity === 'mismatch') {
        notifyOwnerAbsent()
      }
      if (options?.requiredLaunchNonce !== undefined && identity !== 'match') {
        if (!parsedPid || identity !== 'mismatch' || !isPidExited(parsedPid.pid)) {
          notifyOwnerAbsentIfExited(parsedPid?.pid)
          return survived()
        }
      }
      if (parsedPid && identity === 'unknown' && (await unprovableOwnerBlocks())) {
        // Inconclusive inspection proves nothing while the endpoint may still be served.
        notifyOwnerAbsentIfExited(parsedPid.pid)
        warn('[daemon] Preserving daemon that could not be inspected: reason=identity_probe_failed')
        return survived()
      }
      if (parsedPid && identity === 'match') {
        const { pid, startedAtMs } = parsedPid
        const recheckIdentity = () => inspectOwner(parsedPid)
        let discoveredLiveOwner: incarnation.DaemonPidOwner | undefined
        const checkStillOwned = async (): Promise<'owned' | 'absent' | 'unverified'> => {
          const current = await incarnation.readDaemonPidRecordAsync(pidPath)
          if (current === null || !incarnation.sameEndpointIdentity(parsedPid, current)) {
            if (options?.onOwnerConfirmedAbsent && current !== null && !isPidExited(current.pid)) {
              discoveredLiveOwner = current
            }
            return options?.onOwnerConfirmedAbsent && isPidExited(pid) ? 'absent' : 'unverified'
          }
          const recheck = await recheckIdentity()
          return recheck === 'match' ? 'owned' : recheck === 'mismatch' ? 'absent' : 'unverified'
        }
        const preSignalOwnership = await checkStillOwned()
        if (preSignalOwnership !== 'owned' || isCanceled?.() || options?.maySignal?.() === false) {
          if (preSignalOwnership === 'absent') {
            notifyOwnerAbsent()
          } else {
            notifyOwnerAbsentIfExited(pid)
          }
          return survived(false, discoveredLiveOwner)
        }
        const sentSignals = new Set<NodeJS.Signals>()
        try {
          process.kill(pid, 'SIGTERM')
          sentSignals.add('SIGTERM')
        } catch (error) {
          // Only ESRCH proves absence; other errors must not authorize a competing daemon.
          if (!pidIdentity.isNoSuchProcessError(error)) {
            return survived()
          }
        }
        const abortWithWatchedKillCheck = async (): Promise<StaleDaemonKillOutcome> => {
          // Reconcile any watched exit that arrived during post-SIGTERM rechecks while keeping the ownership guard.
          await new Promise<void>((resolve) => setImmediate(resolve))
          const exitMatch = { pid, launchNonce: parsedPid.launchNonce ?? null, startedAtMs }
          const watchedExit = peekDaemonExitRecord(exitMatch)
          if (watchedExit) {
            notifyOwnerAbsent()
            if (exitCausedByDeliveredSignal(watchedExit.code, watchedExit.signal, sentSignals)) {
              takeLastDaemonExit(undefined, exitMatch)
              return survived(true, discoveredLiveOwner)
            }
          } else {
            notifyOwnerAbsentIfExited(pid)
          }
          return survived(false, discoveredLiveOwner)
        }
        let exited = sentSignals.size === 0
        if (sentSignals.size > 0) {
          exited = await waitForProcessExit(pid, KILL_WAIT_MS)
          if (!exited) {
            // Recheck identity after waiting so PID reuse cannot direct SIGKILL at an unrelated process.
            const recheck = await recheckIdentity()
            if (options?.requiredLaunchNonce !== undefined && recheck !== 'match') {
              if (recheck === 'mismatch') {
                notifyOwnerAbsent()
              }
              return await abortWithWatchedKillCheck()
            }
            if (recheck === 'mismatch') {
              warn('[daemon] Skipping SIGKILL for stale daemon: reason=pid_recycled')
              exited = true
            } else if (recheck === 'unknown') {
              // Unknown identity never proves exit, even if the socket is already missing.
              warn(
                '[daemon] Preserving daemon that could not be identified: reason=identity_probe_failed'
              )
              return await abortWithWatchedKillCheck()
            } else {
              const preKillOwnership = await checkStillOwned()
              if (
                preKillOwnership !== 'owned' ||
                isCanceled?.() ||
                options?.maySignal?.() === false
              ) {
                if (preKillOwnership === 'absent') {
                  notifyOwnerAbsent()
                }
                return await abortWithWatchedKillCheck()
              }
              try {
                process.kill(pid, 'SIGKILL')
                sentSignals.add('SIGKILL')
              } catch (error) {
                exited = pidIdentity.isNoSuchProcessError(error)
              }
              // A process in an uninterruptible syscall may survive SIGKILL until the syscall returns.
              exited = exited || (await waitForProcessExit(pid, SIGKILL_CONFIRM_WAIT_MS))
              if (!exited) {
                const watched = await abortWithWatchedKillCheck()
                if (watched.killed) {
                  return watched
                }
                warn('[daemon] Daemon survived SIGKILL: reason=unconfirmed_exit')
              }
            }
          }
        }
        confirmedAbsent = exited
        if (confirmedAbsent) {
          notifyOwnerAbsent()
        }
        let causedBySignal = sentSignals.size > 0 && exited
        if (causedBySignal) {
          // Let any already-reaped local child 'exit' callback run so zombie crashes aren't mistaken for kills.
          await new Promise<void>((resolve) => setImmediate(resolve))
          const exitMatch = { pid, launchNonce: parsedPid.launchNonce ?? null, startedAtMs }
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
      // Any unexpected error after reading a PID record must preserve the PID claim.
      notifyOwnerAbsentIfExited(expected?.pid)
      return survived()
    }
  }
  if (liveOwnerSurvived) {
    // Keep the exclusive PID claim when shutdown cannot establish absence.
    return survived(killedDaemon)
  }
  // Fence removal to the inspected record so a concurrent replacement keeps its ownership.
  const matches = (content: string): boolean => content === record && !isCanceled?.()
  if (record !== undefined && !malformedRecord) {
    await claimAndUnlinkDaemonPidFile(pidPath, matches)
  }
  // Only publishers replace dead endpoints; this probe is advisory and never removes another daemon's name.
  const endpointOutcome = await probeEndpoint(socketPath)
  // Without a confirmed exit — or on any owned/targeted preflight — an inconclusive probe leaves a possible live owner.
  const strictProbe =
    !confirmedAbsent || options?.requiredLaunchNonce !== undefined || expected !== undefined
  if (endpointOutcome === 'connected' || (strictProbe && endpointOutcome === 'unknown')) {
    return survived(killedDaemon)
  }
  if (malformedRecord && probe.endpointIsProvenDead(endpointOutcome)) {
    // A publishing daemon's record is empty until written, so reclaim malformed records only once its endpoint is dead.
    await claimAndUnlinkDaemonPidFile(pidPath, matches)
  }
  return { killed: killedDaemon, liveOwnerSurvived }
}
