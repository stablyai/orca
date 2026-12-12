// SIGKILL skips durable shutdown and instance-lock release; preserve owners that outlast the stop wait.
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import {
  isWindowsRemoteHost,
  joinRemotePath,
  type RemoteHostPlatform
} from '../../ssh/remote-host/ssh-remote-platform'
import {
  ORCAD_LAUNCH_ID_FILENAME,
  ORCAD_LAUNCH_MACHINE_COMMAND,
  ORCAD_PID_FILENAME,
  ORCAD_PID_MACHINE_FILENAME,
  ORCAD_READINESS_FILENAME,
  orcadStagedPidFilename,
  orcadStagedPidMachineFilename,
  orcadStagedReadinessFilename,
  orcadStagedWindowsProcessFilename,
  posixProcessAliveShellFunction,
  posixProcessArgsShellFunction
} from './orcad-remote-host-support'
import { posixSlotProcessScanShellFunction } from './orcad-remote-pid-marker'
import {
  ORCAD_LAUNCHER_FILENAME,
  ORCAD_SERVER_ENTRY_FILENAME
} from '../../../shared/remote-runtime/orcad-distribution/orcad-artifacts'
import { ORCAD_STANDALONE_POSIX_EXECUTABLE } from '../../../shared/remote-runtime/orcad-distribution/orcad-standalone-executable'
import {
  ORCAD_STOP_REQUEST_FILENAME,
  ORCAD_STOP_REQUESTS_CAPABILITY
} from '../../../shared/remote-runtime/orcad-lifecycle/orcad-stop-request'
import { selectOrcadSlotRuntimeCommand } from './orcad-remote-runtime'
import { orcadWindowsSlotOpCommand } from './orcad-remote-windows-node'

/** Corroborate the readiness PID before stopping; justLaunched also covers pre-readiness exits. */
export function stopOrcadCommand(
  host: RemoteHostPlatform,
  remoteInstallDir: string,
  options: { waitSeconds: number } & (
    | { justLaunched: true; launchId?: string }
    | { justLaunched?: false; nodePath: string }
  )
): string {
  if (isWindowsRemoteHost(host)) {
    // Windows termination skips durable shutdown; use the stop-request file.
    return orcadWindowsSlotOpCommand(host, remoteInstallDir, 'stop', [
      remoteInstallDir,
      String(options.waitSeconds),
      options.justLaunched === true ? '1' : '0',
      ...(options.justLaunched === true && options.launchId
        ? [
            orcadStagedWindowsProcessFilename(options.launchId),
            orcadStagedReadinessFilename(options.launchId)
          ]
        : [])
    ])
  }
  const pidFile = quotePosixShell(joinRemotePath(host, remoteInstallDir, ORCAD_PID_FILENAME))
  const pidMachineFile = quotePosixShell(
    joinRemotePath(host, remoteInstallDir, ORCAD_PID_MACHINE_FILENAME)
  )
  const launchIdFile = quotePosixShell(
    joinRemotePath(host, remoteInstallDir, ORCAD_LAUNCH_ID_FILENAME)
  )
  const readiness = quotePosixShell(
    joinRemotePath(host, remoteInstallDir, ORCAD_READINESS_FILENAME)
  )
  const requestFile = quotePosixShell(
    joinRemotePath(host, remoteInstallDir, ORCAD_STOP_REQUEST_FILENAME)
  )
  const launcher = quotePosixShell(joinRemotePath(host, remoteInstallDir, ORCAD_LAUNCHER_FILENAME))
  const server = quotePosixShell(
    joinRemotePath(host, remoteInstallDir, ORCAD_SERVER_ENTRY_FILENAME)
  )
  const standalone = quotePosixShell(
    joinRemotePath(host, remoteInstallDir, ORCAD_STANDALONE_POSIX_EXECUTABLE)
  )
  const launchId = options.justLaunched ? options.launchId : undefined
  const stagedPidFile = launchId
    ? quotePosixShell(joinRemotePath(host, remoteInstallDir, orcadStagedPidFilename(launchId)))
    : null
  const stagedReadinessFile = launchId
    ? quotePosixShell(
        joinRemotePath(host, remoteInstallDir, orcadStagedReadinessFilename(launchId))
      )
    : null
  const stagedMachineFile = launchId
    ? quotePosixShell(
        joinRemotePath(host, remoteInstallDir, orcadStagedPidMachineFilename(launchId))
      )
    : null
  const readRuntimePid = [
    `const r = JSON.parse(require('node:fs').readFileSync(process.argv[1], 'utf8'));`,
    `const pid = r?.type === 'orca_server_ready' ? r.health?.pid : null;`,
    `if (!Number.isSafeInteger(pid) || pid <= 1) process.exit(1);`,
    `const mode = r.health?.stopRequests === ${ORCAD_STOP_REQUESTS_CAPABILITY} ? 'request' : 'signal';`,
    `process.stdout.write(String(pid) + ':' + mode);`
  ].join(' ')
  const cleanupStaged =
    stagedPidFile && stagedReadinessFile && stagedMachineFile
      ? `rm -f ${stagedPidFile} ${stagedReadinessFile} ${stagedMachineFile} 2>/dev/null || true;`
      : ''
  const selectJustLaunchedPid =
    launchId && stagedPidFile && stagedMachineFile
      ? [
          `pid=$(cat ${stagedPidFile} 2>/dev/null); orcad_machine_file=${stagedMachineFile};`,
          'case "$pid" in "" | *[!0-9]* ) pid="";',
          `if [ "$(cat ${launchIdFile} 2>/dev/null)" = ${quotePosixShell(launchId)} ]; then pid=$(cat ${pidFile} 2>/dev/null); orcad_machine_file=${pidMachineFile}; fi;; esac;`
        ]
      : [`pid=$(cat ${pidFile} 2>/dev/null); orcad_machine_file=${pidMachineFile};`]
  return [
    posixProcessAliveShellFunction({ refuseUnverifiable: true }),
    ...(options.justLaunched
      ? [
          posixProcessArgsShellFunction(),
          posixSlotProcessScanShellFunction(),
          `orcad_launcher=${launcher}; orcad_server=${server}; orcad_standalone=${standalone};`,
          'orcad_reused() { { [ "$1" = "$$" ] || [ "$1" = "$PPID" ]; } && return 0; ' +
            'args=$(orcad_args "$1") && [ -n "$args" ] && ' +
            'case "$args" in *"$orcad_launcher"* | *"$orcad_server"* | *"$orcad_standalone --json"*) return 1;; *) return 0;; esac; };',
          `orcad_machine_mismatch() { [ -s "$1" ] || return 1; orcad_rec=$(cat "$1" 2>/dev/null); [ -n "$orcad_rec" ] || return 1; [ "$orcad_rec" != "$({ ${ORCAD_LAUNCH_MACHINE_COMMAND}; } 2>/dev/null)" ]; };`,
          ...selectJustLaunchedPid,
          `case "$pid" in "" | *[!0-9]* ) orcad_slot_busy "$orcad_launcher" "$orcad_server" "$orcad_standalone"; case $? in 1) ${cleanupStaged} echo ALREADY_EXITED;; *) echo NO_PID;; esac; exit 0;; esac;`,
          'if orcad_machine_mismatch "$orcad_machine_file"; then echo UNKNOWN; exit 0; fi;',
          `if orcad_reused "$pid"; then orcad_slot_busy "$orcad_launcher" "$orcad_server" "$orcad_standalone"; case $? in 1) ${cleanupStaged} echo ALREADY_EXITED;; *) echo UNKNOWN;; esac; exit 0; fi;`
        ]
      : [
          `pid=$(cat ${pidFile} 2>/dev/null);`,
          'case "$pid" in "" | *[!0-9]* ) echo NO_PID; exit 0;; esac;'
        ]),
    'stop_mode=signal;',
    // Older launchers recorded a waiting shell, whose exit does not prove runtime exit.
    ...(options.justLaunched
      ? []
      : [
          `runtime_answer=$(cd ${quotePosixShell(remoteInstallDir)} >/dev/null 2>&1 || exit 1; unset BUN_OPTIONS BUN_BE_BUN; ` +
            `${selectOrcadSlotRuntimeCommand(host, remoteInstallDir, options.nodePath)}; ` +
            `if [ -f "$(dirname "$orcad_runtime")/.aot" ] && [ "$(cat "$(dirname "$orcad_runtime")/.aot" 2>/dev/null)" = "1" ]; then "$orcad_runtime" --orca-internal-child read-readiness-pid ${readiness} 2>/dev/null; ` +
            `else BUN_BE_BUN=1 "$orcad_runtime" -e ${quotePosixShell(readRuntimePid)} ${readiness} 2>/dev/null; fi) || { echo UNKNOWN; exit 0; };`,
          '[ "$pid" = "${runtime_answer%%:*}" ] || { echo UNKNOWN; exit 0; };',
          'stop_mode=${runtime_answer#*:};'
        ]),
    `orcad_alive "$pid" || { ${cleanupStaged} echo ALREADY_EXITED; exit 0; };`,
    'if [ "$stop_mode" = request ]; then',
    `( umask 077; : > ${requestFile} ) 2>/dev/null || { echo SIGNAL_FAILED; exit 0; };`,
    'else kill -TERM "$pid" 2>/dev/null || { echo SIGNAL_FAILED; exit 0; }; fi;',
    // Past here the stop may be under way, so a lost or unknown answer must keep the fence.
    'echo SIGNALED;',
    `i=0; while [ "$i" -lt ${options.waitSeconds} ]; do`,
    ...(options.justLaunched
      ? [
          `if ! orcad_alive "$pid" || orcad_reused "$pid"; then ${cleanupStaged} echo STOPPED; exit 0; fi;`
        ]
      : [`orcad_alive "$pid" || { ${cleanupStaged} echo STOPPED; exit 0; };`]),
    'sleep 1; i=$((i + 1)); done;',
    'echo STILL_RUNNING'
  ].join(' ')
}

export type OrcadStopOutcome =
  | 'stopped'
  | 'already-exited'
  | 'no-pid'
  | 'still-running'
  | 'signal-failed'
  /** Windows build lacks graceful stop support. */
  | 'unsupported'
  /** Proven unknown before sending a stop. */
  | 'unknown'
  /** A stop may have been sent; the host may still be changing. */
  | 'unconfirmed'

export function parseOrcadStopOutcome(output: string): OrcadStopOutcome {
  const lines = output
    .trim()
    .split(/\r?\n/u)
    .map((line) => line.trim())
  const last = lines.at(-1) ?? ''
  if (last === 'UNKNOWN' && !lines.includes('SIGNALED')) {
    return 'unknown'
  }
  switch (last) {
    case 'STOPPED':
      return 'stopped'
    case 'ALREADY_EXITED':
      return 'already-exited'
    case 'NO_PID':
      return 'no-pid'
    case 'STILL_RUNNING':
      return 'still-running'
    case 'SIGNAL_FAILED':
      return 'signal-failed'
    case 'UNSUPPORTED':
      return 'unsupported'
    default:
      return 'unconfirmed'
  }
}

export function orcadStopFreedTheHost(outcome: OrcadStopOutcome): boolean {
  return outcome === 'stopped' || outcome === 'already-exited'
}
