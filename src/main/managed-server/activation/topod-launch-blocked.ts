// A launch the slot guard refused spawned nothing and changed nothing; name which check refused.
import { isSshCommandExitError } from '../../ssh/remote-exec/remote-exec-command'
import {
  TOPOD_LAUNCH_BLOCKED_MARKER,
  TOPOD_LAUNCH_BLOCKED_REASON_KEY,
  TOPOD_LAUNCH_SPAWNED_MARKER
} from '../install/topod-remote-pid-marker'

export const TOPOD_RECOVERY_LAUNCH_BLOCKED_CODE = 'topod_recovery_launch_blocked'

/** The guard's reason code when a launch refused before spawning; null for any other failure. */
export function topodLaunchBlockedReason(error: unknown): string | null {
  if (!isSshCommandExitError(error)) {
    return null
  }
  const lines = error.stdout.split(/\r?\n/u).map((line) => line.trim())
  if (!lines.includes(TOPOD_LAUNCH_BLOCKED_MARKER) || lines.includes(TOPOD_LAUNCH_SPAWNED_MARKER)) {
    return null
  }
  const prefix = `${TOPOD_LAUNCH_BLOCKED_REASON_KEY}=`
  const reason = lines.find((line) => line.startsWith(prefix))?.slice(prefix.length) ?? ''
  // The probe's answer is echoed as-is; keep the quoted reason to one short token.
  return reason.replace(/[^A-Za-z0-9_:=.-]/gu, '_').slice(0, 120) || 'unspecified'
}

// Guard codes (topod-remote-pid-marker.ts); F: and U: carry the data-root probe's answer.
const CHECKS: Record<string, string> = {
  M1: 'another start of this server held its launch lock (flock)',
  M2: 'another start of this server held its launch lock',
  M3: 'the launch lock was taken over before the server started',
  P1: 'a process named in the server PID file could not be identified',
  P2: 'another user’s process is named in the server PID file',
  S1: 'the running processes could not all be checked for this server version',
  S2: 'a Topo server for this version runs as another user (started with sudo or su?)',
  U1: 'the server readiness file belongs to another data folder',
  U2: 'the server readiness file is too large to check'
}

/**
 * Another launch, a probe that timed out, a process mid-exit or a scan that raced process churn
 * can clear on its own; wake paths reprobe on the retried code, so a retry is the right answer.
 */
export function topodLaunchBlockClearsItself(reason: string): boolean {
  const probe = /^[FU]:([A-Z_]*)/u.exec(reason)?.[1]
  return (
    /^M[1-3]$/u.test(reason) ||
    reason === 'P1' ||
    reason === 'S1' ||
    probe === 'UNKNOWN' ||
    probe === 'BUSY'
  )
}

function describeCheck(reason: string): string {
  const probe = /^([FU]):([A-Z_]*)/u.exec(reason)
  if (!probe) {
    return CHECKS[reason] ?? 'a launch check failed'
  }
  const which = probe[1] === 'F' ? 'an earlier server instance' : 'this server version'
  return probe[2] === 'BUSY'
    ? `another Topo server still answers on the server data folder (${which})`
    : `Topo could not prove that no earlier server still owns the server data folder (${which}, probe ${probe[2]})`
}

/** Self-clearing refusals on one host, since its last settled recovery, before they are surfaced as lasting. */
export const TOPOD_LAUNCH_BLOCK_RETRY_LIMIT = 3

const RESTART_WSL =
  'for WSL, run wsl --shutdown, which also stops every other distro and Docker Desktop'

const streaks = new Map<string, number>()

/**
 * Counts this refusal on `hostKey` and says whether it should still be retried silently: a
 * self-clearing code is, until TOPOD_LAUNCH_BLOCK_RETRY_LIMIT of them (any mix, such as M1 then
 * M2) have refused since the host's last settled recovery.
 */
export function retryTopodLaunchBlock(hostKey: string, reason: string): boolean {
  if (!topodLaunchBlockClearsItself(reason)) {
    return false
  }
  const count = (streaks.get(hostKey) ?? 0) + 1
  streaks.set(hostKey, count)
  return count < TOPOD_LAUNCH_BLOCK_RETRY_LIMIT
}

/** Only a settled recovery (nothing to recover, or recovered) ends that host's streak. */
export function endTopodLaunchBlockStreak(hostKey: string): void {
  streaks.delete(hostKey)
}

export function describeTopodLaunchBlocked(reason: string, retried = true): string {
  const transient = topodLaunchBlockClearsItself(reason)
  const advice =
    transient && retried
      ? `This usually clears by itself; connect again in a moment. If it keeps happening, restart the host (${RESTART_WSL}).`
      : // wsl --terminate keeps the WSL VM and its boot, so the same check refuses again; --shutdown restarts it.
        `${transient ? `Launch checks that usually clear by themselves refused ${TOPOD_LAUNCH_BLOCK_RETRY_LIMIT} times without a recovery in between, so this is not clearing by itself. ` : ''}` +
        `Stop any topod process left running on the host, or restart the host (${RESTART_WSL}), ` +
        'then connect again; Topo then finishes the interrupted activation.'
  return (
    `The interrupted activation could not be finished: the server did not start because ` +
    `${describeCheck(reason)} (launch check ${reason}). Nothing was started or changed. ${advice}`
  )
}
