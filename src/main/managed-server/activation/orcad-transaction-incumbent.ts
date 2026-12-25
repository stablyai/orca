import type { OrcadActivationLockControl } from './orcad-activation-lock'
import type { OrcadManagedStopRequest } from '../../../shared/remote-runtime/orcad-lifecycle/orcad-stop-request'
import { settleOrcadDecommissionStop } from '../lifecycle/orcad-decommission-stop'
import { OrcadStopDispatchRefusedError } from '../lifecycle/orcad-managed-remote-stop'
import type { OrcadSnapshotVerdict } from './orcad-activation-transaction'
import type { OrcadCandidateProcess } from './orcad-foreground-candidate-process'
import { orcadStopFreedTheHost } from '../install/orcad-remote-process-control'
import {
  ORCAD_LAUNCHER_FILENAME,
  ORCAD_SERVER_ENTRY_FILENAME
} from '../../../shared/remote-runtime/orcad-distribution/orcad-artifacts'
import { ORCAD_STANDALONE_POSIX_EXECUTABLE } from '../../../shared/remote-runtime/orcad-distribution/orcad-standalone-executable'
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import { isWindowsRemoteHost, joinRemotePath } from '../../ssh/remote-host/ssh-remote-platform'
import {
  ORCAD_PID_FILENAME,
  POSIX_NO_SUCH_PROCESS_CASE,
  posixProcessArgsShellFunction
} from '../install/orcad-remote-host-support'
import {
  orcadLivenessProbeCommand,
  orcadLivenessProvenExited,
  parseOrcadLiveness
} from '../install/orcad-remote-launch'
import {
  posixSlotLivePidShellFunction,
  posixSlotServerArgsMatchShellFunction
} from '../install/orcad-remote-pid-marker'
import {
  execOrcadRemote,
  withoutAbortSignal,
  type OrcadLaunchOwnership
} from '../install/orcad-remote-runtime-control'
import {
  launchOrcadSlot,
  orcadSlotDir,
  resolveOrcadSlotIdentity,
  slotProvenStopped,
  stopOrcadSlot,
  stopOrcadSlotKillingStuckBun,
  ORCAD_SLOT_STOP_WAIT_SECONDS,
  type OrcadSlotIdentity,
  type OrcadSlotOptions
} from './orcad-recovery-slot'
import {
  recoverOrcadIncumbent,
  type OrcadIncumbentRecoveryOptions
} from './orcad-incumbent-recovery'
import { errorMessage } from '../../../shared/errors/error-message'
import { isUnconfirmedSshCommandTermination } from '../../ssh/remote-exec/remote-exec-command'

/** A stopped incumbent this update never relaunches needs no build hash; an unreadable one must not block it (#52171). */
export async function resolveTransactionIncumbent(
  options: OrcadSlotOptions,
  version: string,
  leaveStopped: boolean
): Promise<OrcadSlotIdentity | { unverified: string }> {
  try {
    return await resolveOrcadSlotIdentity(options, version)
  } catch (error) {
    if (isUnconfirmedSshCommandTermination(error)) {
      throw error
    }
    return leaveStopped
      ? { version, remoteDir: orcadSlotDir(options, version), buildHash: '' }
      : { unverified: errorMessage(error) }
  }
}

const LEFT_STOPPED = (version: string): string =>
  `orcad ${version} was not running before this update and could not start, so it was left ` +
  'stopped. Orca will try the update again.'

/** Return null on proven exit; otherwise retain the fence when a delivered stop may still change the host. */
export async function stopTransactionIncumbent(
  options: OrcadSlotOptions,
  incumbent: OrcadSlotIdentity,
  lock: OrcadActivationLockControl,
  /** Called when the stop signalled a live process: that incumbent was serving and must be relaunched on rollback. */
  onSignalled?: () => void,
  /** The candidate slot, whose runtime can read owner records if the incumbent's broke. */
  candidateDir?: string,
  managed?: { request: OrcadManagedStopRequest; stillFenced: () => boolean }
): Promise<{ reason: string; stopMayBeUnderway: boolean } | null> {
  if (managed) {
    const stop = await settleOrcadDecommissionStop(options, managed.request, managed.stillFenced)
    if (stop.state === 'exited') {
      onSignalled?.()
      return null
    }
    if (stop.state === 'unsettled') {
      lock.retain()
    }
    return { reason: stop.reason, stopMayBeUnderway: stop.state === 'unsettled' }
  }
  const stopped = await stopOrcadSlot(options, incumbent.remoteDir, false).catch(
    (error: unknown) => {
      if (error instanceof OrcadStopDispatchRefusedError) {
        return error
      }
      throw error
    }
  )
  if (stopped instanceof OrcadStopDispatchRefusedError) {
    return { reason: stopped.message, stopMayBeUnderway: false }
  }
  if (stopped === 'stopped') {
    onSignalled?.()
  }
  if (orcadStopFreedTheHost(stopped)) {
    return null
  }
  // No stop was sent: a slot that died before readiness (or exec) has no PID to agree with (#52171).
  if (
    (stopped === 'unknown' || stopped === 'no-pid') &&
    (await slotProvenStopped(options, incumbent.remoteDir, candidateDir ? [candidateDir] : []))
  ) {
    return null
  }
  // Only a stop that may have been delivered can still change the host; otherwise nothing happened.
  const stopMayBeUnderway = stopped === 'still-running' || stopped === 'unconfirmed'
  if (stopMayBeUnderway) {
    lock.retain()
  }
  return {
    reason:
      `Could not verify that orcad ${incumbent.version} exited within ` +
      `${ORCAD_SLOT_STOP_WAIT_SECONDS}s (${stopped}).`,
    stopMayBeUnderway
  }
}

export async function restartAfterSnapshotFailure(
  options: OrcadSlotOptions,
  incumbent: OrcadSlotIdentity,
  lock: OrcadActivationLockControl,
  /** The incumbent was proven not running and could not start before this update (#52171). */
  leaveStopped = false
): Promise<string> {
  if (leaveStopped) {
    // Nothing changed the state and nothing ran before; relaunching a known-failing slot would only retain the fence.
    lock.recovered()
    return LEFT_STOPPED(incumbent.version)
  }
  try {
    await launchOrcadSlot(withoutAbortSignal(options), incumbent)
    lock.recovered()
    return `orcad ${incumbent.version} was restarted and is serving again.`
  } catch (error) {
    lock.retain()
    return `restarting orcad ${incumbent.version} failed: ${errorMessage(error)} This host requires recovery.`
  }
}

/** Restore changed state and incumbent only after both slots prove exit; refusal retains the fence. */
export async function putTransactionIncumbentBack(
  options: OrcadIncumbentRecoveryOptions,
  lock: OrcadActivationLockControl,
  input: {
    transactionStartedAt: string
    launchedVersion: string | null
    incumbent: OrcadSlotIdentity | null
    restoreState: OrcadSnapshotVerdict | null
    launchedFromState?: OrcadSnapshotVerdict | null
    candidateProcess?: OrcadCandidateProcess
  },
  /** False when the caller saw only its own child exit: the slots are then probed again. */
  slotsProvenExited = true
): Promise<string | null> {
  try {
    const recovery = await recoverOrcadIncumbent(withoutAbortSignal(options), {
      ...input,
      slotsProvenExited
    })
    if (recovery.outcome === 'refused') {
      lock.retain()
      return recovery.reason
    }
    lock.recovered()
    return null
  } catch (error) {
    lock.retain()
    return `Restoring the previous version failed: ${errorMessage(error)} This host requires recovery.`
  }
}

/** Stop the rejected candidate before safely restoring incumbent state. */
export async function restoreAfterRejectedCandidate(
  options: OrcadSlotOptions,
  lock: OrcadActivationLockControl,
  input: {
    launchedDir: string
    launchedVersion: string
    transactionStartedAt: string
    incumbent: OrcadSlotIdentity | null
    restoreState: OrcadSnapshotVerdict | null
    launchedFromState?: OrcadSnapshotVerdict | null
    /** See restartAfterSnapshotFailure: restore state, but do not relaunch an unstartable incumbent. */
    leaveIncumbentStopped?: boolean
    /** Distinguishes whether this attempt spawned, reused, or was blocked before spawning. */
    launchOwnership?: OrcadLaunchOwnership
    /** Spawned POSIX PID so rejection cleanup never stops a later launch in the same slot. */
    launchSpawnedPid?: number | null
  }
): Promise<string> {
  const { launchedDir, leaveIncumbentStopped, launchOwnership, launchSpawnedPid, ...restore } =
    input
  if (launchOwnership === 'reused') {
    lock.retain()
    return (
      `orcad ${input.launchedVersion} was already running before this launch attempt, so it was ` +
      'not stopped and nothing was restored over state it may own. This host requires recovery.'
    )
  }
  const blockedProbeCommand = isWindowsRemoteHost(options.host)
    ? orcadLivenessProbeCommand(options.host, launchedDir)
    : (() => {
        const lockDir = quotePosixShell(
          joinRemotePath(options.host, launchedDir, '.orcad-launch.lock.d')
        )
        const launcher = quotePosixShell(
          joinRemotePath(options.host, launchedDir, ORCAD_LAUNCHER_FILENAME)
        )
        const server = quotePosixShell(
          joinRemotePath(options.host, launchedDir, ORCAD_SERVER_ENTRY_FILENAME)
        )
        const standalone = quotePosixShell(
          joinRemotePath(options.host, launchedDir, ORCAD_STANDALONE_POSIX_EXECUTABLE)
        )
        const pidFile = quotePosixShell(
          joinRemotePath(options.host, launchedDir, ORCAD_PID_FILENAME)
        )
        const slotDir = quotePosixShell(launchedDir)
        // Require a UID-scoped slot-wide scan (safe under hidepid=1, without a self-matching subshell) plus PID marker check.
        return (
          `if [ -e ${lockDir} ]; then echo UNKNOWN; exit 0; fi; ` +
          `orcad_ldir=${slotDir}; orcad_pid=${pidFile}; orcad_launcher=${launcher}; orcad_server=${server}; orcad_standalone=${standalone}; orcad_legacy_rt=${quotePosixShell(options.nodePath ?? '')}; ` +
          `${posixProcessArgsShellFunction()} ` +
          `orcad_pid_state() { orcad_pe=$(LC_ALL=C kill -0 "$1" 2>&1) || { case "$orcad_pe" in ${POSIX_NO_SUCH_PROCESS_CASE}) return 1;; *) return 2;; esac; }; orcad_st=$(ps -o stat= -p "$1" 2>/dev/null) && [ -n "$orcad_st" ] || orcad_st=$(cat "/proc/$1/stat" 2>/dev/null) && orcad_st=\${orcad_st##*") "}; case "$orcad_st" in Z*) return 1;; esac; return 0; }; ` +
          `${posixSlotServerArgsMatchShellFunction()} ${posixSlotLivePidShellFunction()} ` +
          'orcad_slot_live_pid; case $? in 1) ;; 0) echo LIVE; exit 0 ;; *) echo UNKNOWN; exit 0 ;; esac; ' +
          'orcad_bp=$(cat "$orcad_pid" 2>/dev/null); ' +
          'case "$orcad_bp" in "" | 0* | *[!0-9]* ) echo DEAD ;; * ) ' +
          'orcad_pid_state "$orcad_bp"; case $? in 1) echo DEAD ;; 0) orcad_ma=$(orcad_args "$orcad_bp") && { orcad_matches_args "$orcad_ma" && echo LIVE || echo DEAD; } || echo UNKNOWN ;; *) echo UNKNOWN ;; esac ;; esac; ' +
          `if [ -e ${lockDir} ]; then echo UNKNOWN; fi`
        )
      })()
  const blockedSlotCleared = async (candidateAnswers = true): Promise<string> => {
    const cleanOptions = withoutAbortSignal(options)
    const liveness = parseOrcadLiveness(await execOrcadRemote(cleanOptions, blockedProbeCommand))
    if (!orcadLivenessProvenExited(liveness)) {
      return liveness.toLowerCase()
    }
    const fallbackDirs = input.incumbent ? [input.incumbent.remoteDir] : []
    const cleared = await slotProvenStopped(
      cleanOptions,
      launchedDir,
      fallbackDirs,
      candidateAnswers
    )
    if (!cleared) {
      return 'data-root-held'
    }
    const finalLiveness = parseOrcadLiveness(
      await execOrcadRemote(cleanOptions, blockedProbeCommand)
    )
    return orcadLivenessProvenExited(finalLiveness) ? 'already-exited' : finalLiveness.toLowerCase()
  }
  const canStopVerifiedCandidate =
    launchOwnership === 'launched' &&
    (isWindowsRemoteHost(options.host) || launchSpawnedPid != null)
  const rawStopped = !canStopVerifiedCandidate
    ? await blockedSlotCleared().catch((error: unknown) => `unverifiable: ${errorMessage(error)}`)
    : await stopOrcadSlotKillingStuckBun(
        withoutAbortSignal(options),
        launchedDir,
        launchSpawnedPid ?? undefined
      ).catch((error: unknown) => `unverifiable: ${errorMessage(error)}`)
  const stopped =
    canStopVerifiedCandidate &&
    (rawStopped === 'stopped' ||
      rawStopped === 'killed' ||
      rawStopped === 'no-pid' ||
      rawStopped === 'already-exited')
      ? await blockedSlotCleared(rawStopped !== 'killed').catch(
          (error: unknown) => `unverifiable: ${errorMessage(error)}`
        )
      : rawStopped
  if (stopped !== 'stopped' && stopped !== 'already-exited') {
    lock.retain()
    return (
      `orcad ${input.launchedVersion} could not be confirmed stopped (${stopped}), so nothing ` +
      'was restored over state it may still own. This host requires recovery.'
    )
  }
  const failure = await putTransactionIncumbentBack(
    leaveIncumbentStopped ? { ...options, skipIncumbentLaunch: true } : options,
    lock,
    restore
  )
  return (
    failure ??
    (input.incumbent && leaveIncumbentStopped
      ? LEFT_STOPPED(input.incumbent.version)
      : input.incumbent
        ? `orcad ${input.incumbent.version} was restarted and is serving again.`
        : 'No previous version was active, so this host is now serving nothing.')
  )
}
