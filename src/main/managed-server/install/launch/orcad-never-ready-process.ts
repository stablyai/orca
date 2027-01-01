/** Names and stops a slot's server that never became ready, so no readiness message can vouch for its PID. POSIX hosts only. */
import { quotePosixShell } from '#shared/shell/launch/shell-argument-quoting'
import {
  joinRemotePath,
  type RemoteHostPlatform
} from '../../../ssh/remote-host/ssh-remote-platform'
import {
  assertPosixOrcadHost,
  ORCAD_PID_FILENAME,
  ORCAD_READINESS_FILENAME,
  ORCAD_READINESS_MAX_BYTES,
  posixProcessAliveShellFunction
} from '../orcad-remote-host-support'
import { posixSlotServerIdentityShell } from '../orcad-remote-process-control'

/** A PID alone can be reused; with its start time it names one process. */
export type OrcadSlotProcess = { pid: number; startedAt: string }

type SlotServer = { host: RemoteHostPlatform; remoteInstallDir: string; nodePath: string }

// Linux counts from boot, so a clock change cannot age a process there; macOS has only wall-clock times.
const STARTED_FUNCTION =
  'orcad_started() { if orcad_ps=$(cat "/proc/$1/stat" 2>/dev/null); then orcad_ps=${orcad_ps##*") "}; set -- $orcad_ps; echo "${20}"; ' +
  'else set -- $(TZ=UTC0 LC_ALL=C ps -o lstart= -p "$1" 2>/dev/null); echo "$*"; fi; };'

/** Prints `<pid>`, its start time and its age (either may be empty), or nothing unless the PID file names this slot's live server. */
export function orcadSlotProcessCommand(slot: SlotServer): string {
  assertPosixOrcadHost(slot.host)
  const pidFile = quotePosixShell(
    joinRemotePath(slot.host, slot.remoteInstallDir, ORCAD_PID_FILENAME)
  )
  return [
    `pid=$(cat ${pidFile} 2>/dev/null);`,
    'case "$pid" in "" | 0* | 1 | *[!0-9]* ) exit 0;; esac;',
    posixSlotServerIdentityShell(slot.host, slot.remoteInstallDir, slot.nodePath),
    STARTED_FUNCTION,
    'orcad_ma=$(orcad_args "$pid") && orcad_matches_args "$orcad_ma" || exit 0;',
    'orcad_s=$(orcad_started "$pid"); echo "$pid"; echo "$orcad_s";',
    'if read -r orcad_up orcad_rest 2>/dev/null < /proc/uptime; then',
    'orcad_hz=$(getconf CLK_TCK 2>/dev/null) || orcad_hz=100;',
    'case "$orcad_s" in "" | *[!0-9]*) ;; *) echo "$((${orcad_up%%.*} - orcad_s / orcad_hz))";; esac;',
    'else ps -o etime= -p "$pid" 2>/dev/null; fi; exit 0'
  ].join(' ')
}

export function parseOrcadSlotProcess(
  output: string
): { process: OrcadSlotProcess; ageSeconds: number | null } | null {
  const [pid = '', startedAt = '', age = ''] = output.split('\n').map((line) => line.trim())
  if (!/^[1-9]\d*$/u.test(pid) || !startedAt) {
    return null
  }
  // Seconds, or ps's [[days-]hours:]minutes:seconds.
  const ageSeconds = /^(?:(?:\d+-)?\d+:)?(?:\d+:)?\d+$/u.test(age)
    ? age
        .split(/[-:]/u)
        .toReversed()
        .reduce((sum, part, index) => sum + Number(part) * [1, 60, 3600, 86_400][index], 0)
    : null
  return { process: { pid: Number(pid), startedAt }, ageSeconds }
}

/** Signals only that process, and only while it still runs this slot's server, is not paused and never became ready. */
export function stopNeverReadyOrcadCommand(
  slot: SlotServer,
  target: OrcadSlotProcess,
  signal: 'TERM' | 'KILL',
  waitSeconds: number
): string {
  assertPosixOrcadHost(slot.host)
  const readiness = quotePosixShell(
    joinRemotePath(slot.host, slot.remoteInstallDir, ORCAD_READINESS_FILENAME)
  )
  return [
    posixProcessAliveShellFunction({ refuseUnverifiable: true }),
    posixSlotServerIdentityShell(slot.host, slot.remoteInstallDir, slot.nodePath),
    STARTED_FUNCTION,
    `pid=${String(target.pid)};`,
    'orcad_alive "$pid" || { echo ALREADY_EXITED; exit 0; };',
    'case "$orcad_stat" in "" | [Tt]*) echo UNKNOWN; exit 0;; esac;',
    'orcad_ma=$(orcad_args "$pid") && orcad_matches_args "$orcad_ma" || { echo UNKNOWN; exit 0; };',
    `[ "$(orcad_started "$pid")" = ${quotePosixShell(target.startedAt)} ] || { echo UNKNOWN; exit 0; };`,
    // Last, so a server that became ready meanwhile is never signalled.
    `if head -c ${String(ORCAD_READINESS_MAX_BYTES)} ${readiness} 2>/dev/null | grep -q orca_server_ready; then echo UNKNOWN; exit 0; fi;`,
    `kill -${signal} "$pid" 2>/dev/null || { echo SIGNAL_FAILED; exit 0; };`,
    'echo SIGNALED;',
    `orcad_gone() { orcad_alive "$pid" || { echo ${signal === 'KILL' ? 'KILLED' : 'STOPPED'}; exit 0; }; };`,
    `i=0; while [ "$i" -lt ${String(waitSeconds)} ]; do orcad_gone; sleep 1; i=$((i + 1)); done; orcad_gone;`,
    'echo STILL_RUNNING'
  ].join(' ')
}
