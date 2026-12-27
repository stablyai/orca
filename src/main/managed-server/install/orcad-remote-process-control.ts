// SIGKILL skips durable shutdown and instance-lock release; preserve owners that outlast the stop wait.
import {
  ORCAD_LAUNCHER_FILENAME,
  ORCAD_SERVER_ENTRY_FILENAME
} from '../../../shared/remote-runtime/orcad-distribution/orcad-artifacts'
import { ORCAD_STANDALONE_POSIX_EXECUTABLE } from '../../../shared/remote-runtime/orcad-distribution/orcad-standalone-executable'
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import {
  isWindowsRemoteHost,
  joinRemotePath,
  type RemoteHostPlatform
} from '../../ssh/remote-host/ssh-remote-platform'
import {
  ORCAD_READINESS_FILENAME,
  ORCAD_READINESS_MAX_BYTES,
  ORCAD_PID_FILENAME,
  posixProcessAliveShellFunction,
  posixProcessArgsShellFunction,
  posixSlotPidReusedShellFunction
} from './orcad-remote-host-support'
import { posixSlotServerArgsMatchShellFunction } from './orcad-remote-pid-marker'
import {
  ORCAD_STOP_REQUEST_FILENAME,
  ORCAD_STOP_REQUESTS_CAPABILITY
} from '../../../shared/remote-runtime/orcad-lifecycle/orcad-stop-request'
import { selectOrcadSlotRuntimeCommand } from './orcad-remote-runtime'
import { orcadWindowsSlotOpCommand } from './orcad-remote-windows-node'

/** Defines `orcad_args` and `orcad_matches_args`, which accept only this slot's server command line. */
export function posixSlotServerIdentityShell(
  host: RemoteHostPlatform,
  remoteInstallDir: string,
  nodePath: string
): string {
  return [
    posixProcessArgsShellFunction(),
    `orcad_runtime=$( { ${selectOrcadSlotRuntimeCommand(host, remoteInstallDir, nodePath)}; } >/dev/null 2>&1 && printf "%s" "$orcad_runtime" ) || orcad_runtime=;`,
    `orcad_launcher=${quotePosixShell(joinRemotePath(host, remoteInstallDir, ORCAD_LAUNCHER_FILENAME))};`,
    `orcad_server=${quotePosixShell(joinRemotePath(host, remoteInstallDir, ORCAD_SERVER_ENTRY_FILENAME))};`,
    `orcad_standalone=${quotePosixShell(joinRemotePath(host, remoteInstallDir, ORCAD_STANDALONE_POSIX_EXECUTABLE))};`,
    `orcad_legacy_rt=${quotePosixShell(nodePath)};`,
    posixSlotServerArgsMatchShellFunction()
  ].join(' ')
}

/** Corroborate the readiness PID before stopping; justLaunched also covers pre-readiness exits. */
export function stopOrcadCommand(
  host: RemoteHostPlatform,
  remoteInstallDir: string,
  options: { waitSeconds: number; killBunAfterWait?: boolean } & (
    | { justLaunched: true; expectedPid?: number; nodePath?: string }
    | { justLaunched?: false; nodePath: string }
  )
): string {
  if (isWindowsRemoteHost(host)) {
    // Windows termination skips durable shutdown; use the stop-request file.
    return orcadWindowsSlotOpCommand(host, remoteInstallDir, 'stop', [
      remoteInstallDir,
      String(options.waitSeconds),
      options.justLaunched === true ? '1' : '0'
    ])
  }
  const pidFile = quotePosixShell(joinRemotePath(host, remoteInstallDir, ORCAD_PID_FILENAME))
  const readiness = quotePosixShell(
    joinRemotePath(host, remoteInstallDir, ORCAD_READINESS_FILENAME)
  )
  const requestFile = quotePosixShell(
    joinRemotePath(host, remoteInstallDir, ORCAD_STOP_REQUEST_FILENAME)
  )
  const readRuntimePid = [
    `const fs = require('node:fs');`,
    `const cap = ${String(ORCAD_READINESS_MAX_BYTES)};`,
    `let fd;`,
    `try {`,
    `  fd = fs.openSync(process.argv[1], 'r');`,
    `  const buf = Buffer.alloc(cap);`,
    `  let n = 0;`,
    `  while (n < cap) { const c = fs.readSync(fd, buf, n, cap - n, null); if (c <= 0) break; n += c; }`,
    `  let r = null;`,
    `  for (const line of buf.subarray(0, n).toString('utf8').split('\\n')) {`,
    `    const t = line.trim();`,
    `    if (!t.startsWith('{')) continue;`,
    `    try { const p = JSON.parse(t); if (p && typeof p === 'object' && p.type === 'orca_server_ready') { r = p; break; } } catch {}`,
    `  }`,
    `  const pid = r?.health?.pid ?? null;`,
    `  if (!Number.isSafeInteger(pid) || pid <= 1) process.exit(1);`,
    `  const mode = r.health?.stopRequests === ${ORCAD_STOP_REQUESTS_CAPABILITY} ? 'request' : 'signal';`,
    `  process.stdout.write(String(pid) + ':' + mode);`,
    `} finally { if (fd !== undefined) try { fs.closeSync(fd); } catch {} }`
  ].join(' ')
  // Legacy AOT binaries parse readiness whole; pipe each candidate line via /dev/stdin without BUN_BE_BUN.
  const aotReadinessFallback = [
    `head -c ${String(ORCAD_READINESS_MAX_BYTES)} ${readiness} 2>/dev/null | {`,
    'while IFS= read -r orcad_rl || [ -n "$orcad_rl" ]; do',
    // Leading "(" keeps bash 3.2 (macOS /bin/sh) from closing $( at the case pattern's ")".
    `case "$orcad_rl" in (*'{'*'"type":"orca_server_ready"'* | *'{'*'"type": "orca_server_ready"'*)`,
    'printf "%s\\n" "$orcad_rl" | "$orcad_runtime" --orca-internal-child read-readiness-pid /dev/stdin 2>/dev/null && exit 0;;',
    'esac; done; exit 1; }'
  ].join(' ')
  const slotIdentitySetup = posixSlotServerIdentityShell(
    host,
    remoteInstallDir,
    options.nodePath ?? ''
  )
  const waitSeconds = Math.max(0, Math.floor(options.waitSeconds))
  // Wait long enough for orcad's 1s stop-request poll, then fall back to graceful SIGTERM (skipped when waitSeconds <= 1).
  const requestFallbackAt = Math.min(3, Math.max(1, Math.floor(waitSeconds / 2)))
  return [
    posixProcessAliveShellFunction({ refuseUnverifiable: true }),
    `pid=$(cat ${pidFile} 2>/dev/null);`,
    'orcad_has_pid=1;',
    ...(options.justLaunched && options.expectedPid !== undefined
      ? [
          `if [ -z "$pid" ]; then orcad_has_pid=0; elif [ "$pid" != ${String(options.expectedPid)} ]; then echo UNKNOWN; exit 0; fi;`,
          `pid=${String(options.expectedPid)};`,
          'orcad_alive "$pid" || { [ "$orcad_has_pid" = 1 ] && echo ALREADY_EXITED || echo NO_PID; exit 0; };',
          slotIdentitySetup,
          'orcad_ma=$(orcad_args "$pid") && orcad_matches_args "$orcad_ma" || { echo UNKNOWN; exit 0; };'
        ]
      : ['case "$pid" in "" | *[!0-9]* ) echo NO_PID; exit 0;; esac;']),
    'stop_mode=signal;',
    // Older launchers recorded a waiting shell, whose exit does not prove runtime exit.
    ...(options.justLaunched
      ? []
      : [
          slotIdentitySetup,
          `runtime_answer=$(cd ${quotePosixShell(remoteInstallDir)} >/dev/null 2>&1 || exit 1; unset BUN_OPTIONS BUN_BE_BUN; ` +
            '[ -n "$orcad_runtime" ] || exit 1; ' +
            `if [ -f "$(dirname "$orcad_runtime")/.aot" ] && [ "$(cat "$(dirname "$orcad_runtime")/.aot" 2>/dev/null)" = "1" ]; then ` +
            `"$orcad_runtime" --orca-internal-child read-readiness-pid ${readiness} 2>/dev/null || { ${aotReadinessFallback}; } || { [ -n "$orcad_legacy_rt" ] && [ -x "$orcad_legacy_rt" ] && "$orcad_legacy_rt" -e ${quotePosixShell(readRuntimePid)} ${readiness} 2>/dev/null; }; ` +
            `else BUN_BE_BUN=1 "$orcad_runtime" -e ${quotePosixShell(readRuntimePid)} ${readiness} 2>/dev/null; fi) || { echo UNKNOWN; exit 0; };`,
          '[ "$pid" = "${runtime_answer%%:*}" ] || { echo UNKNOWN; exit 0; };',
          'stop_mode=${runtime_answer#*:};',
          posixSlotPidReusedShellFunction(),
          // Only the slot's own orcad reads a stop request, but a signal would reach whatever reused the PID.
          '[ "$stop_mode" = request ] || ! orcad_reused "$pid" || { echo ALREADY_EXITED; exit 0; };'
        ]),
    'orcad_alive "$pid" || { echo ALREADY_EXITED; exit 0; };',
    'orcad_used_request=0;',
    'if [ "$stop_mode" = request ]; then',
    `if ( umask 077; : > ${requestFile} ) 2>/dev/null; then orcad_used_request=1;`,
    // Only fall back to SIGTERM after proving the live PID still belongs to this slot.
    'else orcad_ma=$(orcad_args "$pid") && orcad_matches_args "$orcad_ma" || { orcad_alive "$pid" || { echo ALREADY_EXITED; exit 0; }; echo UNKNOWN; exit 0; }; kill -TERM "$pid" 2>/dev/null || { echo SIGNAL_FAILED; exit 0; }; fi;',
    'else kill -TERM "$pid" 2>/dev/null || { echo SIGNAL_FAILED; exit 0; }; fi;',
    // Past here the stop may be under way, so a lost or unknown answer must keep the fence.
    'echo SIGNALED;',
    `i=0; while [ "$i" -lt ${String(waitSeconds)} ]; do`,
    `orcad_alive "$pid" || { [ "$orcad_used_request" = 1 ] && rm -f ${requestFile} 2>/dev/null || :; [ "$orcad_has_pid" = 1 ] && echo STOPPED || echo NO_PID; exit 0; };`,
    `if [ "$orcad_used_request" = 1 ] && [ "$i" -eq ${String(requestFallbackAt)} ] && [ -e ${requestFile} ]; then if orcad_ma=$(orcad_args "$pid") && orcad_matches_args "$orcad_ma"; then rm -f ${requestFile} 2>/dev/null || :; orcad_used_request=0; kill -TERM "$pid" 2>/dev/null || :; else orcad_alive "$pid" || { rm -f ${requestFile} 2>/dev/null || :; [ "$orcad_has_pid" = 1 ] && echo STOPPED || echo NO_PID; exit 0; }; fi; fi;`,
    'sleep 1; i=$((i + 1)); done;',
    `orcad_alive "$pid" || { [ "$orcad_used_request" = 1 ] && rm -f ${requestFile} 2>/dev/null || :; [ "$orcad_has_pid" = 1 ] && echo STOPPED || echo NO_PID; exit 0; };`,
    ...(options.killBunAfterWait
      ? [
          // Bun only: a stuck server would otherwise hold the host for good, and its terminals live elsewhere.
          'case "$(ps -o stat= -p "$pid" 2>/dev/null)" in [Tt]*) echo STILL_RUNNING; exit 0;; esac;',
          'if [ -x "$orcad_standalone" ] && orcad_ma=$(orcad_args "$pid") && orcad_matches_args "$orcad_ma"; then',
          'kill -KILL "$pid" 2>/dev/null || :; i=0; while [ "$i" -lt 5 ]; do',
          'orcad_alive "$pid" || { echo KILLED; exit 0; }; sleep 1; i=$((i + 1)); done; fi;'
        ]
      : []),
    'echo STILL_RUNNING'
  ].join(' ')
}

export type OrcadStopOutcome =
  | 'stopped'
  /** A stuck Bun server, whose own runtime may hang again if asked anything. */
  | 'killed'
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
    case 'KILLED':
      return 'killed'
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
  return outcome === 'stopped' || outcome === 'killed' || outcome === 'already-exited'
}
