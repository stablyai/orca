// Wait on-host in one bounded exec; repeated SSH polling spawned process bursts and triggered Windows EDR.
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import {
  isWindowsRemoteHost,
  joinRemotePath,
  type RemoteHostPlatform
} from '../../ssh/remote-host/ssh-remote-platform'
import {
  ORCAD_LAUNCH_ID_FILENAME,
  ORCAD_PID_FILENAME,
  ORCAD_PID_MACHINE_FILENAME,
  ORCAD_READINESS_FILENAME,
  ORCAD_READINESS_MAX_BYTES,
  ORCAD_LAUNCH_MACHINE_COMMAND,
  ORCAD_WINDOWS_PROCESS_FILENAME,
  POSIX_NO_SUCH_PROCESS_CASE,
  orcadStagedPidFilename,
  orcadStagedPidMachineFilename,
  orcadStagedReadinessFilename,
  orcadStagedWindowsProcessFilename
} from './orcad-remote-host-support'
import {
  ORCAD_LAUNCH_SSH_SESSION_FILENAME,
  orcadStagedLaunchSshSessionFilename,
  recordsOrcadLaunchSshSession
} from './orcad-launch-ssh-session'
import {
  parseOrcadReadinessOutput,
  readOrcadReadinessCommand,
  type OrcadReadinessParse
} from './orcad-remote-launch'
import {
  orcadWindowsSlotOpCommand,
  readOrcadWindowsEncodedAnswer
} from './orcad-remote-windows-node'
import { ORCAD_WINDOWS_READINESS_MARKER } from '../host-state/orcad-windows-host-script'

// Stay below the 30-second exec timeout so waits can answer before channel expiry.
export const ORCAD_READINESS_WAIT_MAX_SECONDS = 20

const ORCAD_LAUNCH_EXITED_MARKER = 'ORCAD_LAUNCH_EXITED'

export type OrcadStagedReadinessWait = {
  launchId: string
  userDataDir?: string
}

function posixReadinessWaitCommand(
  host: RemoteHostPlatform,
  remoteInstallDir: string,
  waitSeconds: number,
  staged?: OrcadStagedReadinessWait
): string {
  const canonicalFile = quotePosixShell(
    joinRemotePath(host, remoteInstallDir, ORCAD_READINESS_FILENAME)
  )
  const canonicalPid = quotePosixShell(joinRemotePath(host, remoteInstallDir, ORCAD_PID_FILENAME))
  const canonicalPidMachine = quotePosixShell(
    joinRemotePath(host, remoteInstallDir, ORCAD_PID_MACHINE_FILENAME)
  )
  const canonicalLaunchId = quotePosixShell(
    joinRemotePath(host, remoteInstallDir, ORCAD_LAUNCH_ID_FILENAME)
  )
  const quotedLaunchId = staged ? quotePosixShell(staged.launchId) : ''
  const file = staged
    ? quotePosixShell(
        joinRemotePath(host, remoteInstallDir, orcadStagedReadinessFilename(staged.launchId))
      )
    : canonicalFile
  const read = `head -c ${ORCAD_READINESS_MAX_BYTES + 1} ${file} 2>/dev/null`
  const pidFile = staged
    ? quotePosixShell(
        joinRemotePath(host, remoteInstallDir, orcadStagedPidFilename(staged.launchId))
      )
    : canonicalPid
  const pidMachine = staged
    ? quotePosixShell(
        joinRemotePath(host, remoteInstallDir, orcadStagedPidMachineFilename(staged.launchId))
      )
    : canonicalPidMachine
  const stagedSession =
    staged?.userDataDir && recordsOrcadLaunchSshSession(host)
      ? quotePosixShell(
          joinRemotePath(
            host,
            staged.userDataDir,
            orcadStagedLaunchSshSessionFilename(staged.launchId)
          )
        )
      : null
  const canonicalSession =
    staged?.userDataDir && recordsOrcadLaunchSshSession(host)
      ? quotePosixShell(joinRemotePath(host, staged.userDataDir, ORCAD_LAUNCH_SSH_SESSION_FILENAME))
      : null
  const cleanupStaged = staged
    ? `rm -f ${file} ${pidFile} ${pidMachine}${stagedSession ? ` ${stagedSession}` : ''} 2>/dev/null || true;`
    : ''
  const readCanonical = `head -c ${ORCAD_READINESS_MAX_BYTES + 1} ${canonicalFile} 2>/dev/null`
  // Retried waits after a transport drop must still see readiness already promoted for this launchId.
  const alreadyPromoted = staged
    ? `if [ ! -e ${file} ] && [ "$(cat ${canonicalLaunchId} 2>/dev/null)" = ${quotedLaunchId} ] && [ -s ${canonicalFile} ]; then ${readCanonical} && exit 0; exit 1; fi;`
    : ''
  // Copy-promote all required markers before unlinking staged files or printing readiness, so partial failures can retry.
  const promoteAndEmit = staged
    ? [
        `if [ -s ${file} ] && [ "$(${read} | wc -l)" -gt 0 ] && [ "$(${read} | wc -c)" -le ${ORCAD_READINESS_MAX_BYTES} ] && grep -q '"orca_server_ready"' ${file} 2>/dev/null; then`,
        'orcad_promote() { orcad_tmp="$2.promote.$$"; cp "$1" "$orcad_tmp" 2>/dev/null && chmod 600 "$orcad_tmp" 2>/dev/null && mv -f "$orcad_tmp" "$2" 2>/dev/null && return 0; rm -f "$orcad_tmp" 2>/dev/null || true; return 1; };',
        `orcad_promote ${file} ${canonicalFile} || exit 1;`,
        `if [ -s ${pidFile} ]; then orcad_promote ${pidFile} ${canonicalPid} || exit 1; elif [ ! -s ${canonicalPid} ]; then exit 1; fi;`,
        `if [ -s ${pidMachine} ]; then orcad_promote ${pidMachine} ${canonicalPidMachine} || exit 1; fi;`,
        ...(stagedSession && canonicalSession
          ? [
              `if [ -s ${stagedSession} ]; then orcad_promote ${stagedSession} ${canonicalSession} || exit 1; fi;`
            ]
          : []),
        `orcad_lid_tmp=${canonicalLaunchId}.promote.$$;`,
        `printf '%s\\n' ${quotedLaunchId} > "$orcad_lid_tmp" 2>/dev/null && chmod 600 "$orcad_lid_tmp" 2>/dev/null && mv -f "$orcad_lid_tmp" ${canonicalLaunchId} 2>/dev/null || { rm -f "$orcad_lid_tmp" 2>/dev/null || true; exit 1; };`,
        cleanupStaged,
        `${readCanonical} || exit 1;`,
        `else ${read} || true; fi;`
      ].join(' ')
    : `${read} || true;`
  return [
    ...(alreadyPromoted ? [alreadyPromoted] : []),
    // Fail early only on proven exit from the launching machine; shared homes and unverified PIDs must keep waiting.
    `orcad_launch_here() { orcad_recorded=$(cat ${pidMachine} 2>/dev/null) && [ -n "$orcad_recorded" ] && [ "$orcad_recorded" = "$(${ORCAD_LAUNCH_MACHINE_COMMAND} 2>/dev/null)" ]; };`,
    `orcad_launch_exited() { orcad_launch_here || return 1; pid=$(cat ${pidFile} 2>/dev/null); case "$pid" in "" | *[!0-9]*) return 1;; esac;`,
    `probe_error=$(LC_ALL=C kill -0 "$pid" 2>&1) || { case "$probe_error" in ${POSIX_NO_SUCH_PROCESS_CASE}) return 0;; esac; return 1; };`,
    'case "$(ps -o stat= -p "$pid" 2>/dev/null)" in Z*) return 0;; esac; return 1; };',
    // Probe fractional sleep once; POSIX hosts may support only integer seconds.
    'if sleep 0.05 2>/dev/null; then orcad_readiness_wait_step=0.05; orcad_readiness_full_every=5;',
    'else orcad_readiness_wait_step=1; orcad_readiness_full_every=1; fi;',
    // Bound elapsed time, not iterations: slow filesystem reads otherwise overrun the client exec deadline.
    `orcad_readiness_wait_end=$(($(date +%s) + ${waitSeconds})); orcad_readiness_polls=0; orcad_readiness_exited=0;`,
    // Between full checks (every 0.25 s) only a builtin test watches for the file, so polling spawns nothing.
    `while :; do if [ -s ${file} ] || [ $((orcad_readiness_polls % orcad_readiness_full_every)) -eq 0 ]; then`,
    '[ "$(date +%s)" -lt "$orcad_readiness_wait_end" ] || break;',
    `[ "$(${read} | wc -l)" -gt 0 ] && break;`,
    `[ "$(${read} | wc -c)" -gt ${ORCAD_READINESS_MAX_BYTES} ] && break;`,
    'orcad_launch_exited && { orcad_readiness_exited=1; break; };',
    'fi; orcad_readiness_polls=$((orcad_readiness_polls + 1)); sleep "$orcad_readiness_wait_step"; done;',
    `if [ "$orcad_readiness_exited" = 1 ]; then ${cleanupStaged} echo ${ORCAD_LAUNCH_EXITED_MARKER};`,
    `else ${promoteAndEmit} fi`
  ].join(' ')
}

export function orcadReadinessWaitCommand(
  host: RemoteHostPlatform,
  remoteInstallDir: string,
  waitSeconds: number,
  staged?: OrcadStagedReadinessWait
): string {
  const seconds = Math.max(0, Math.min(ORCAD_READINESS_WAIT_MAX_SECONDS, Math.ceil(waitSeconds)))
  if (!isWindowsRemoteHost(host)) {
    return posixReadinessWaitCommand(host, remoteInstallDir, seconds, staged)
  }
  const readinessPath = joinRemotePath(
    host,
    remoteInstallDir,
    staged ? orcadStagedReadinessFilename(staged.launchId) : ORCAD_READINESS_FILENAME
  )
  const extra = staged
    ? [
        joinRemotePath(host, remoteInstallDir, ORCAD_READINESS_FILENAME),
        joinRemotePath(host, remoteInstallDir, orcadStagedWindowsProcessFilename(staged.launchId)),
        joinRemotePath(host, remoteInstallDir, ORCAD_WINDOWS_PROCESS_FILENAME)
      ]
    : []
  return orcadWindowsSlotOpCommand(host, remoteInstallDir, 'readiness-wait', [
    readinessPath,
    String(ORCAD_READINESS_MAX_BYTES),
    String(seconds),
    ...extra
  ])
}

export function parseOrcadReadinessWaitOutput(
  host: RemoteHostPlatform,
  output: string
): OrcadReadinessParse {
  return parseOrcadReadinessOutput(
    isWindowsRemoteHost(host)
      ? (readOrcadWindowsEncodedAnswer(output, ORCAD_WINDOWS_READINESS_MARKER) ?? '')
      : withoutLaunchExitedMarker(output)
  )
}

export function orcadLaunchExitedDuringWait(host: RemoteHostPlatform, output: string): boolean {
  return !isWindowsRemoteHost(host) && output.startsWith(`${ORCAD_LAUNCH_EXITED_MARKER}\n`)
}

function withoutLaunchExitedMarker(output: string): string {
  return output.startsWith(`${ORCAD_LAUNCH_EXITED_MARKER}\n`)
    ? output.slice(ORCAD_LAUNCH_EXITED_MARKER.length + 1)
    : output
}

export function readOrcadReadinessNowCommand(
  host: RemoteHostPlatform,
  remoteInstallDir: string
): string {
  // Windows host wait with zero delay substitutes for the unavailable head command.
  return isWindowsRemoteHost(host)
    ? orcadReadinessWaitCommand(host, remoteInstallDir, 0)
    : readOrcadReadinessCommand(host, remoteInstallDir)
}
