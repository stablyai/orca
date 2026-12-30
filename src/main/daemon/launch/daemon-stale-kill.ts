import { readFile } from 'node:fs/promises'
import { safeCallback } from './daemon-cleanup-probes'
import { waitForDrainingOwnerExit } from './daemon-guard-liveness'
import {
  isPidExited,
  KILL_WAIT_MS,
  stopIdentifiedDaemon,
  trackOwnerAbsence
} from './daemon-identified-stop'
import { waitForDaemonEndpointAndProcessDead } from './daemon-endpoint-exit-wait'
import { daemonHostsWork } from './daemon-hosted-work'
import { getDaemonPidPath } from './daemon-spawner'
import { noteSilentDaemonKept } from './silent-daemon'
import { claimAndUnlinkDaemonPidFile } from './daemon-pid-cleanup'
import * as probe from '../endpoint/publication/daemon-endpoint-probe'
import * as incarnation from '../endpoint/identity/daemon-endpoint-incarnation'
import { parseDaemonPidOwner } from '../endpoint/identity/daemon-pid-file-parse'
import * as pidIdentity from '../endpoint/identity/daemon-pid-identity'
import { PROTOCOL_VERSION } from '../protocol/daemon-protocol-version'
import { isFileMissing } from '../../../shared/errors/errno-code'

const KILL_POLL_MS = 100

/** Inject probe verdicts because non-socket errno differs across platforms (macOS ENOTSOCK, Linux refused). */
export type StaleDaemonKillOptions = {
  /** null means the caller observed no owner before probing. */
  expectedOwner?: incarnation.DaemonPidOwner | null
  /** A hung authenticated launch requires independent argv and OS start-time evidence. */
  requiredLaunchNonce?: string
  isCanceled?: () => boolean
  maySignal?: () => boolean
  /** Spare a reachable daemon that still runs terminals or chat agents, or may; for stops nobody asked for. */
  preserveHostedWork?: boolean
  probeEndpoint?: (socketPath: string) => Promise<probe.SocketProbeOutcome>
  /** Override how long missing-pidPath exit-drain polling waits on a proven-dead endpoint (tests). */
  exitDrainWaitMs?: number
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

async function mayHostWork(runtimeDir: string, daemonPid: number): Promise<boolean> {
  const hostsWork = await daemonHostsWork(runtimeDir, daemonPid)
  if (hostsWork === false) {
    return false
  }
  safeCallback(() =>
    console.warn(
      `[daemon] Preserving unresponsive daemon: reason=${hostsWork ? 'hosts_running_work' : 'hosted_work_unverifiable'}`
    )
  )
  return true
}

async function probeEndpointAfterStop(
  probeEndpoint: (socketPath: string) => Promise<probe.SocketProbeOutcome>,
  socketPath: string,
  pidPath: string,
  stoppedPid: number | undefined
): Promise<probe.SocketProbeOutcome> {
  if (process.platform === 'win32' && stoppedPid !== undefined) {
    // A busy Windows still accepts connections to an exited daemon's pipe for a moment.
    await waitForDaemonEndpointAndProcessDead(socketPath, pidPath, stoppedPid, KILL_WAIT_MS, {
      acceptUnlinkedAfterRetire: true,
      listenerDrainMs: KILL_WAIT_MS
    })
  }
  return probeEndpoint(socketPath)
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
  const absence = trackOwnerAbsence(options?.onOwnerConfirmedAbsent)
  const expected = options?.expectedOwner
  // An owner that cannot be identified blocks only while something may still serve the endpoint.
  const unprovableOwnerBlocks = async (): Promise<boolean> =>
    !probe.endpointIsProvenDead(await probeEndpoint(socketPath))
  const mustPreserveMissingOrTorn = async (forceGuard: boolean, tornRecord: boolean) => {
    const liveness = await waitForDrainingOwnerExit({
      owner: expected,
      socketPath,
      tokenPath,
      probeEndpoint,
      waitMs: options?.exitDrainWaitMs ?? KILL_WAIT_MS,
      pollMs: KILL_POLL_MS,
      isCanceled,
      allowDrainWait: !forceGuard && !tornRecord
    })
    if (expected && liveness === 'exited') {
      absence.notify()
    }
    return (
      forceGuard ||
      liveness === 'live' ||
      (liveness === 'unverifiable' && (await unprovableOwnerBlocks())) ||
      (options?.requiredLaunchNonce !== undefined && (tornRecord || !expected))
    )
  }
  const inspectOwner = (owner: NonNullable<ReturnType<typeof parseDaemonPidOwner>>) =>
    pidIdentity.inspectDaemonProcessIdentity(owner.pid, {
      socketPath,
      tokenPath,
      recorded: owner,
      launchSocketPath: owner.launchSocketPath,
      launchTokenPath: owner.launchTokenPath,
      requiredLaunchNonce: options?.requiredLaunchNonce,
      expectedLaunchNonce: owner.launchNonce ?? undefined
    })
  let killedDaemon = false
  let stoppedPid: number | undefined
  // Capture the inspected owner so cleanup cannot remove a later incarnation's record.
  let record: string | undefined
  let malformedRecord = false
  try {
    record = await readFile(pidPath, 'utf8')
  } catch (error) {
    if (await mustPreserveMissingOrTorn(!isFileMissing(error), false)) {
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
        absence.notifyIfExited(expected?.pid)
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
        absence.notify()
      }
      if (
        options?.requiredLaunchNonce !== undefined &&
        identity !== 'match' &&
        (!parsedPid || identity !== 'mismatch' || !isPidExited(parsedPid.pid))
      ) {
        absence.notifyIfExited(parsedPid?.pid)
        return survived()
      }
      if (parsedPid && identity === 'unknown' && (await unprovableOwnerBlocks())) {
        // Inconclusive inspection proves nothing while the endpoint may still be served.
        absence.notifyIfExited(parsedPid.pid)
        warn('[daemon] Preserving daemon that could not be inspected: reason=identity_probe_failed')
        return survived()
      }
      if (parsedPid && identity === 'match') {
        // Behind a dead endpoint nobody can reach the work again, so keeping the daemon saves nothing.
        if (
          options?.preserveHostedWork &&
          (await unprovableOwnerBlocks()) &&
          (await mayHostWork(runtimeDir, parsedPid.pid))
        ) {
          absence.notifyIfExited(parsedPid.pid)
          noteSilentDaemonKept(parsedPid)
          return survived()
        }
        const stop = await stopIdentifiedDaemon(
          { owner: parsedPid, pidPath, inspect: () => inspectOwner(parsedPid), absence },
          options ?? {}
        )
        if (stop.kind === 'preserve') {
          return survived(stop.killed, stop.observedLiveOwner)
        }
        if (!stop.exited) {
          // Unconfirmed exit preserves ownership to prevent a competing replacement.
          return survived()
        }
        killedDaemon = stop.killed
        stoppedPid = parsedPid.pid
      }
    } catch {
      // Any unexpected error after reading a PID record must preserve the PID claim.
      absence.notifyIfExited(expected?.pid)
      return survived()
    }
  }
  // Fence removal to the inspected record so a concurrent replacement keeps its ownership.
  const matches = (content: string): boolean => content === record && !isCanceled?.()
  if (record !== undefined && !malformedRecord) {
    await claimAndUnlinkDaemonPidFile(pidPath, matches)
  }
  // Only publishers replace dead endpoints; this probe is advisory and never removes another daemon's name.
  const endpointOutcome = await probeEndpointAfterStop(
    probeEndpoint,
    socketPath,
    pidPath,
    stoppedPid
  )
  // Without a confirmed exit — or on any owned/targeted preflight — an inconclusive probe leaves a possible live owner.
  const strictProbe =
    stoppedPid === undefined || options?.requiredLaunchNonce !== undefined || expected !== undefined
  if (endpointOutcome === 'connected' || (strictProbe && endpointOutcome === 'unknown')) {
    return survived(killedDaemon)
  }
  if (malformedRecord && probe.endpointIsProvenDead(endpointOutcome)) {
    // A publishing daemon's record is empty until written, so reclaim malformed records only once its endpoint is dead.
    await claimAndUnlinkDaemonPidFile(pidPath, matches)
  }
  return { killed: killedDaemon, liveOwnerSurvived: false }
}
