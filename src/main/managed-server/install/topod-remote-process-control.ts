// SIGKILL skips durable shutdown and instance-lock release; preserve owners that outlast the stop wait.
import {
  TOPOD_LAUNCHER_FILENAME,
  TOPOD_SERVER_ENTRY_FILENAME
} from '../../../shared/remote-runtime/topod-distribution/topod-artifacts'
import { TOPOD_STANDALONE_POSIX_EXECUTABLE } from '../../../shared/remote-runtime/topod-distribution/topod-standalone-executable'
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import {
  isWindowsRemoteHost,
  joinRemotePath,
  type RemoteHostPlatform
} from '../../ssh/remote-host/ssh-remote-platform'
import {
  TOPOD_READINESS_FILENAME,
  TOPOD_PID_FILENAME,
  posixProcessAliveShellFunction,
  posixProcessArgsShellFunction
} from './topod-remote-host-support'
import { posixSlotServerArgsMatchShellFunction } from './topod-remote-pid-marker'
import {
  TOPOD_STOP_REQUEST_FILENAME,
  TOPOD_STOP_REQUESTS_CAPABILITY
} from '../../../shared/remote-runtime/topod-lifecycle/topod-stop-request'
import { selectTopodSlotRuntimeCommand } from './topod-remote-runtime'
import { topodWindowsSlotOpCommand } from './topod-remote-windows-node'

/** Corroborate the readiness PID before stopping; justLaunched also covers pre-readiness exits. */
export function stopTopodCommand(
  host: RemoteHostPlatform,
  remoteInstallDir: string,
  options: { waitSeconds: number } & (
    | { justLaunched: true; expectedPid?: number; nodePath?: string }
    | { justLaunched?: false; nodePath: string }
  )
): string {
  if (isWindowsRemoteHost(host)) {
    // Windows termination skips durable shutdown; use the stop-request file.
    return topodWindowsSlotOpCommand(host, remoteInstallDir, 'stop', [
      remoteInstallDir,
      String(options.waitSeconds),
      options.justLaunched === true ? '1' : '0'
    ])
  }
  const pidFile = quotePosixShell(joinRemotePath(host, remoteInstallDir, TOPOD_PID_FILENAME))
  const readiness = quotePosixShell(
    joinRemotePath(host, remoteInstallDir, TOPOD_READINESS_FILENAME)
  )
  const requestFile = quotePosixShell(
    joinRemotePath(host, remoteInstallDir, TOPOD_STOP_REQUEST_FILENAME)
  )
  const readRuntimePid = [
    `const r = JSON.parse(require('node:fs').readFileSync(process.argv[1], 'utf8'));`,
    `const pid = r?.type === 'topo_server_ready' ? r.health?.pid : null;`,
    `if (!Number.isSafeInteger(pid) || pid <= 1) process.exit(1);`,
    `const mode = r.health?.stopRequests === ${TOPOD_STOP_REQUESTS_CAPABILITY} ? 'request' : 'signal';`,
    `process.stdout.write(String(pid) + ':' + mode);`
  ].join(' ')
  return [
    posixProcessAliveShellFunction({ refuseUnverifiable: true }),
    `pid=$(cat ${pidFile} 2>/dev/null);`,
    'topod_has_pid=1;',
    ...(options.justLaunched && options.expectedPid !== undefined
      ? [
          `if [ -z "$pid" ]; then topod_has_pid=0; elif [ "$pid" != ${String(options.expectedPid)} ]; then echo UNKNOWN; exit 0; fi;`,
          `pid=${String(options.expectedPid)};`,
          'topod_alive "$pid" || { [ "$topod_has_pid" = 1 ] && echo ALREADY_EXITED || echo NO_PID; exit 0; };',
          `${posixProcessArgsShellFunction()} ` +
            `topod_runtime=$( { ${selectTopodSlotRuntimeCommand(host, remoteInstallDir, options.nodePath ?? '')}; } >/dev/null 2>&1 && printf "%s" "$topod_runtime" ) || topod_runtime=; ` +
            `topod_launcher=${quotePosixShell(joinRemotePath(host, remoteInstallDir, TOPOD_LAUNCHER_FILENAME))}; ` +
            `topod_server=${quotePosixShell(joinRemotePath(host, remoteInstallDir, TOPOD_SERVER_ENTRY_FILENAME))}; ` +
            `topod_standalone=${quotePosixShell(joinRemotePath(host, remoteInstallDir, TOPOD_STANDALONE_POSIX_EXECUTABLE))}; ` +
            `topod_legacy_rt=${quotePosixShell(options.nodePath ?? '')}; ` +
            `${posixSlotServerArgsMatchShellFunction()} ` +
            'topod_ma=$(topod_args "$pid") && topod_matches_args "$topod_ma" || { echo UNKNOWN; exit 0; };'
        ]
      : ['case "$pid" in "" | *[!0-9]* ) echo NO_PID; exit 0;; esac;']),
    'stop_mode=signal;',
    // Older launchers recorded a waiting shell, whose exit does not prove runtime exit.
    ...(options.justLaunched
      ? []
      : [
          `runtime_answer=$(cd ${quotePosixShell(remoteInstallDir)} >/dev/null 2>&1 || exit 1; unset BUN_OPTIONS BUN_BE_BUN; ` +
            `${selectTopodSlotRuntimeCommand(host, remoteInstallDir, options.nodePath)}; ` +
            `if [ -f "$(dirname "$topod_runtime")/.aot" ] && [ "$(cat "$(dirname "$topod_runtime")/.aot" 2>/dev/null)" = "1" ]; then "$topod_runtime" --orca-internal-child read-readiness-pid ${readiness} 2>/dev/null; ` +
            `else BUN_BE_BUN=1 "$topod_runtime" -e ${quotePosixShell(readRuntimePid)} ${readiness} 2>/dev/null; fi) || { echo UNKNOWN; exit 0; };`,
          '[ "$pid" = "${runtime_answer%%:*}" ] || { echo UNKNOWN; exit 0; };',
          'stop_mode=${runtime_answer#*:};'
        ]),
    'topod_alive "$pid" || { echo ALREADY_EXITED; exit 0; };',
    'if [ "$stop_mode" = request ]; then',
    `( umask 077; : > ${requestFile} ) 2>/dev/null || { echo SIGNAL_FAILED; exit 0; };`,
    'else kill -TERM "$pid" 2>/dev/null || { echo SIGNAL_FAILED; exit 0; }; fi;',
    // Past here the stop may be under way, so a lost or unknown answer must keep the fence.
    'echo SIGNALED;',
    `i=0; while [ "$i" -lt ${options.waitSeconds} ]; do`,
    'topod_alive "$pid" || { [ "$topod_has_pid" = 1 ] && echo STOPPED || echo NO_PID; exit 0; };',
    'sleep 1; i=$((i + 1)); done;',
    'echo STILL_RUNNING'
  ].join(' ')
}

export type TopodStopOutcome =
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

export function parseTopodStopOutcome(output: string): TopodStopOutcome {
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

export function topodStopFreedTheHost(outcome: TopodStopOutcome): boolean {
  return outcome === 'stopped' || outcome === 'already-exited'
}
