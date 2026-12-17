// A launch the slot guard refused spawned nothing and changed nothing; name which check refused.
import { isSshCommandExitError } from '../../ssh/remote-exec/remote-exec-command'
import {
  ORCAD_LAUNCH_BLOCKED_MARKER,
  ORCAD_LAUNCH_BLOCKED_REASON_KEY,
  ORCAD_LAUNCH_SPAWNED_MARKER
} from '../install/orcad-remote-pid-marker'

export const ORCAD_RECOVERY_LAUNCH_BLOCKED_CODE = 'orcad_recovery_launch_blocked'

/** The guard's reason when a launch refused before spawning; null for any other failure. */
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

/** Only another launch holding the slot's launch mutex clears by itself; retrying anything else repeats the same refusal. */
export function orcadLaunchBlockClearsItself(reason: string): boolean {
  return reason.startsWith('mutex-')
}

export function describeOrcadLaunchBlocked(reason: string): string {
  const cause = orcadLaunchBlockClearsItself(reason)
    ? 'another start of this server was still running on the host'
    : reason.startsWith('pid-') || reason.startsWith('slot-scan')
      ? 'a process Orca cannot identify may already be running this server version'
      : 'Orca could not prove that no earlier Orca server still owns the server data folder'
  return (
    `The interrupted activation could not be finished: the server did not start because ${cause} ` +
    `(launch check: ${reason}). Nothing was started or changed. Stop any orcad process left ` +
    'running on the host, or restart the host (for WSL, run wsl --terminate on the distro), then ' +
    'connect again; Orca then finishes the interrupted activation.'
  )
}
