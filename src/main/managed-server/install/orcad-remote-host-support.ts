// Windows operations use the host script; only POSIX command builders use this guard.
import { randomBytes } from 'node:crypto'
import {
  isWindowsRemoteHost,
  type RemoteHostPlatform
} from '../../ssh/remote-host/ssh-remote-platform'

export class OrcadRemoteLaunchUnsupportedError extends Error {
  readonly code = 'orcad_remote_launch_unsupported_host'
  constructor(hostLabel: string) {
    super(
      `This orcad command does not run on a ${hostLabel} host. The install transaction is ` +
        'host-agnostic, but this step is a POSIX command with a separate Windows path.'
    )
    this.name = 'OrcadRemoteLaunchUnsupportedError'
  }
}

export function assertPosixOrcadHost(host: RemoteHostPlatform): void {
  if (isWindowsRemoteHost(host)) {
    throw new OrcadRemoteLaunchUnsupportedError('Windows')
  }
}

/** Candidate stdout containing readiness; bounded below even if other output follows. */
export const ORCAD_READINESS_FILENAME = '.orcad-readiness'
export const ORCAD_LOG_FILENAME = 'orcad.log'
// Candidate stdout is untrusted in size; never read runaway output whole.
export const ORCAD_READINESS_MAX_BYTES = 256 * 1024

export const ORCAD_PID_FILENAME = '.orcad-pid'
/** Pair the PID with boot ID and node name; shared home paths cannot identify a machine. */
export const ORCAD_PID_MACHINE_FILENAME = `${ORCAD_PID_FILENAME}-machine`
/** Emit nothing without a boot ID; launch and later wait compare this identity. */
export const ORCAD_LAUNCH_MACHINE_COMMAND = 'cat /proc/sys/kernel/random/boot_id&&uname -n'

/** Windows pairs PID with creation time because PID reuse alone cannot identify the process. */
export const ORCAD_WINDOWS_PROCESS_FILENAME = '.orcad-process.json'

/** Records which launch ID promoted the canonical markers so retries and stop can identify it. */
export const ORCAD_LAUNCH_ID_FILENAME = '.orcad-launch-id'

const ORCAD_LAUNCH_ID_PATTERN = /^[A-Za-z0-9._-]+$/u

export function createOrcadLaunchId(): string {
  return `${process.pid}-${randomBytes(6).toString('hex')}`
}

function assertOrcadLaunchId(launchId: string): string {
  if (!ORCAD_LAUNCH_ID_PATTERN.test(launchId)) {
    throw new Error(`orcad_launch_id_invalid:${launchId}`)
  }
  return launchId
}

/** Per-launch temp markers prevent rejected duplicate launches from clobbering a live slot (#59592). */
export function orcadStagedReadinessFilename(launchId: string): string {
  return `${ORCAD_READINESS_FILENAME}.launch-${assertOrcadLaunchId(launchId)}`
}

export function orcadStagedPidFilename(launchId: string): string {
  return `${ORCAD_PID_FILENAME}.launch-${assertOrcadLaunchId(launchId)}`
}

export function orcadStagedPidMachineFilename(launchId: string): string {
  return `${ORCAD_PID_MACHINE_FILENAME}.launch-${assertOrcadLaunchId(launchId)}`
}

export function orcadStagedWindowsProcessFilename(launchId: string): string {
  return `${ORCAD_WINDOWS_PROCESS_FILENAME}.launch-${assertOrcadLaunchId(launchId)}`
}

/** ESRCH text: bash, dash and BusyBox print "No such process"; zsh and ksh print it lowercase (#34149). */
export const POSIX_NO_SUCH_PROCESS_CASE = '*[Nn]"o such process"*'

/** kill -0 includes zombies; ps excludes them, while missing evidence conservatively retains the process. */
export function posixProcessAliveShellFunction(
  options: { refuseUnverifiable?: boolean } = {}
): string {
  // Destructive lifecycle steps need explicit absence; permission failures cannot prove exit.
  const probe = options.refuseUnverifiable
    ? 'probe_error=$(LC_ALL=C kill -0 "$1" 2>&1) || { ' +
      `case "$probe_error" in ${POSIX_NO_SUCH_PROCESS_CASE}) return 1;; ` +
      '*) echo UNKNOWN; exit 0;; esac; }; '
    : 'kill -0 "$1" 2>/dev/null || return 1; '
  return (
    `orcad_alive() { ${probe}` +
    'orcad_stat=$(ps -o stat= -p "$1" 2>/dev/null) && [ -n "$orcad_stat" ] || ' +
    // Field 3 of /proc/<pid>/stat follows the last ")": comm itself may hold spaces or parens.
    'orcad_stat=$(cat "/proc/$1/stat" 2>/dev/null) && orcad_stat=${orcad_stat##*") "}; ' +
    'case "$orcad_stat" in Z*) return 1;; esac; return 0; };'
  )
}

/** Prints a PID's full argv: prefers `/proc` on Linux to avoid 80-col `ps` truncation, falls back to `ps -ww` on BSD/macOS. */
export function posixProcessArgsShellFunction(): string {
  return (
    'orcad_args() { if [ -r "/proc/$1/cmdline" ]; then ' +
    'orcad_argv=$(tr "\\000" " " 2>/dev/null < "/proc/$1/cmdline") || return 1; ' +
    // Kernel threads and zombies have no argv; their stat line still names them.
    '[ -n "$orcad_argv" ] || orcad_argv=$(cat "/proc/$1/stat" 2>/dev/null) || return 1; ' +
    'else orcad_argv=$(ps -ww -o args= -p "$1" 2>/dev/null) && [ -n "$orcad_argv" ] || return 1; fi; ' +
    'printf "%s\\n" "$orcad_argv"; };'
  )
}
