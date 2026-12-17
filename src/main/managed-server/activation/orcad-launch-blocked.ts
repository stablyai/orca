// A launch the slot guard refused spawned nothing and changed nothing; name which check refused.
import { isSshCommandExitError } from '../../ssh/remote-exec/remote-exec-command'
import {
  ORCAD_LAUNCH_BLOCKED_MARKER,
  ORCAD_LAUNCH_BLOCKED_REASON_KEY,
  ORCAD_LAUNCH_SPAWNED_MARKER
} from '../install/orcad-remote-pid-marker'

export const ORCAD_RECOVERY_LAUNCH_BLOCKED_CODE = 'orcad_recovery_launch_blocked'

/** The guard's reason code when a launch refused before spawning; null for any other failure. */
export function orcadLaunchBlockedReason(error: unknown): string | null {
  if (!isSshCommandExitError(error)) {
    return null
  }
  const lines = error.stdout.split(/\r?\n/u).map((line) => line.trim())
  if (!lines.includes(ORCAD_LAUNCH_BLOCKED_MARKER) || lines.includes(ORCAD_LAUNCH_SPAWNED_MARKER)) {
    return null
  }
  const prefix = `${ORCAD_LAUNCH_BLOCKED_REASON_KEY}=`
  const reason = lines.find((line) => line.startsWith(prefix))?.slice(prefix.length) ?? ''
  // The probe's answer is echoed as-is; keep the quoted reason to one short token.
  return reason.replace(/[^A-Za-z0-9_:=.-]/gu, '_').slice(0, 120) || 'unspecified'
}

// Guard codes (orcad-remote-pid-marker.ts); F: and U: carry the data-root probe's answer.
const CHECKS: Record<string, string> = {
  M1: 'another start of this server held its launch lock (flock)',
  M2: 'another start of this server held its launch lock',
  M3: 'the launch lock was taken over before the server started',
  P1: 'a process named in the server PID file could not be identified',
  P2: 'another user’s process is named in the server PID file',
  S1: 'the running processes could not all be checked for this server version',
  S2: 'an Orca server for this version runs as another user (started with sudo or su?)',
  U1: 'the server readiness file belongs to another data folder',
  U2: 'the server readiness file is too large to check'
}

/**
 * Another launch, a probe that timed out, a process mid-exit or a scan that raced process churn
 * can clear on its own; wake paths reprobe on the retried code, so a retry is the right answer.
 */
export function orcadLaunchBlockClearsItself(reason: string): boolean {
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
    ? `another Orca server still answers on the server data folder (${which})`
    : `Orca could not prove that no earlier server still owns the server data folder (${which}, probe ${probe[2]})`
}

/** Self-clearing refusals on one host, since its last settled recovery, before they are surfaced as lasting. */
export const ORCAD_LAUNCH_BLOCK_RETRY_LIMIT = 3

const RESTART_WSL =
  'for WSL, run wsl --shutdown, which also stops every other distro and Docker Desktop'

const streaks = new Map<string, number>()

/**
 * Counts this refusal on `hostKey` and says whether it should still be retried silently: a
 * self-clearing code is, until ORCAD_LAUNCH_BLOCK_RETRY_LIMIT of them (any mix, such as M1 then
 * M2) have refused since the host's last settled recovery.
 */
export function retryOrcadLaunchBlock(hostKey: string, reason: string): boolean {
  if (!orcadLaunchBlockClearsItself(reason)) {
    return false
  }
  const count = (streaks.get(hostKey) ?? 0) + 1
  streaks.set(hostKey, count)
  return count < ORCAD_LAUNCH_BLOCK_RETRY_LIMIT
}

/** Only a settled recovery (nothing to recover, or recovered) ends that host's streak. */
export function endOrcadLaunchBlockStreak(hostKey: string): void {
  streaks.delete(hostKey)
}

export function describeOrcadLaunchBlocked(reason: string, retried = true): string {
  const transient = orcadLaunchBlockClearsItself(reason)
  const advice =
    transient && retried
      ? `This usually clears by itself; connect again in a moment. If it keeps happening, restart the host (${RESTART_WSL}).`
      : // wsl --terminate keeps the WSL VM and its boot, so the same check refuses again; --shutdown restarts it.
        `${transient ? `Launch checks that usually clear by themselves refused ${ORCAD_LAUNCH_BLOCK_RETRY_LIMIT} times without a recovery in between, so this is not clearing by itself. ` : ''}` +
        `Stop any orcad process left running on the host, or restart the host (${RESTART_WSL}), ` +
        'then connect again; Orca then finishes the interrupted activation.'
  return (
    `The interrupted activation could not be finished: the server did not start because ` +
    `${describeCheck(reason)} (launch check ${reason}). Nothing was started or changed. ${advice}`
  )
}
