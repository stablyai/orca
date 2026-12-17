// Redirect detached candidate stdout to its version directory so readiness does not hold SSH open.
import type { TopodLaunchEnvEntry } from './topod-host-transport'
import {
  TOPOD_LAUNCHER_FILENAME,
  TOPOD_SERVER_ENTRY_FILENAME
} from '../../../shared/remote-runtime/topod-distribution/topod-artifacts'
import { TOPOD_STANDALONE_POSIX_EXECUTABLE } from '../../../shared/remote-runtime/topod-distribution/topod-standalone-executable'
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import {
  isWindowsRemoteHost,
  joinRemotePath,
  remoteBasename,
  remoteDirname,
  type RemoteHostPlatform
} from '../../ssh/remote-host/ssh-remote-platform'
import { RELAY_REMOTE_DIR } from './remote-install-root'
import { TOPOD_WSL_HOST_ENV } from '../../../shared/remote-runtime/serve-supervisor/topod-server-launch-env'
import {
  assertPosixTopodHost as assertPosixHost,
  TOPOD_LOG_FILENAME,
  TOPOD_PID_FILENAME,
  TOPOD_LAUNCH_MACHINE_COMMAND,
  TOPOD_PID_MACHINE_FILENAME,
  TOPOD_READINESS_FILENAME,
  TOPOD_READINESS_MAX_BYTES,
  posixProcessAliveShellFunction,
  posixProcessArgsShellFunction
} from './topod-remote-host-support'
import {
  TOPOD_LAUNCH_SPAWNED_MARKER,
  posixSlotProcessScanShellFunction,
  posixWaitForSlotExecCommand,
  writeTopodPidAtomicallyCommand
} from './topod-remote-pid-marker'
import { buildCompactSlotLaunchGuard } from './topod-cross-ns-probe'
import type { ServeReadiness } from '../../server/serve-readiness'
import { selectTopodSlotRuntimeCommand } from './topod-remote-runtime'
import { TOPOD_STOP_REQUEST_FILENAME } from '../../../shared/remote-runtime/topod-lifecycle/topod-stop-request'
import { topodWindowsSlotOpCommand } from './topod-remote-windows-node'
import {
  captureTopodLaunchSshSessionCommand,
  recordsTopodLaunchSshSession,
  writeTopodLaunchSshSessionCommand
} from './topod-launch-ssh-session'
import { topodLaunchSshAuthSockParts, type PreparedLaunchSshAuthSock } from './topod-ssh-auth-sock'
import {
  TOPOD_E2E_IDLE_TIMEOUT_ENV,
  readTopodE2EIdleTimeoutMs
} from '../../../shared/remote-runtime/topod-lifecycle/topod-idle-exit'
import { TOPOD_MANAGED_ACTIVATION_ROOT_ENV } from '../../../shared/remote-runtime/serve-supervisor/topod-managed-launch-env'

export type TopodLaunchSpec = {
  remoteInstallDir: string
  nodePath: string
  fullVersion: string
  /** Shared across versions; rollback requires a snapshot. */
  userDataDir: string
  bindHost: string
  port: number
  /** Shared activation fence; managed SSH launches may idle out. */
  activationRoot: string
}

/** Older topod versions ignore these launch variables. */
export function topodManagedLaunchEnv(
  spec: TopodLaunchSpec,
  env: NodeJS.ProcessEnv = process.env
): [string, string][] {
  const e2eTimeout = readTopodE2EIdleTimeoutMs(env)
  return [
    [TOPOD_MANAGED_ACTIVATION_ROOT_ENV, spec.activationRoot],
    ...(e2eTimeout === null
      ? []
      : [[TOPOD_E2E_IDLE_TIMEOUT_ENV, String(e2eTimeout)] satisfies [string, string]])
  ]
}

/** WSL without systemd kills nohup children with wsl.exe --exec; use a separate session. */
export type TopodLaunchDetach = 'nohup' | 'setsid'

/** Halving V8's 16 MB semi-spaces saves ~30 MB idle RSS; a CLI flag because the heap cannot be resized later. */
export const TOPOD_RUNTIME_V8_FLAGS = '--max-semi-space-size=8'

/** Pass bind explicitly so launch policy cannot change with installed-version defaults. */
export function topodLaunchCommand(
  host: RemoteHostPlatform,
  spec: TopodLaunchSpec,
  detach: TopodLaunchDetach = 'nohup',
  hostEnv: readonly TopodLaunchEnvEntry[] = [],
  options: { preparedSshAuthSock?: PreparedLaunchSshAuthSock | null } = {}
): string {
  assertPosixHost(host)
  const authSock = topodLaunchSshAuthSockParts(options.preparedSshAuthSock)
  // Relative artifact paths + single shell variables ($topod_sd/$topod_ud) keep long paths O(1) inside WSL command budgets.
  const dir = '"$topod_sd"'
  const readiness = quotePosixShell(TOPOD_READINESS_FILENAME)
  const log = quotePosixShell(TOPOD_LOG_FILENAME)
  const pidFile = '"$topod_pid"'
  const entry = `"$topod_sd/${TOPOD_LAUNCHER_FILENAME}"`
  const standalone = `"$topod_sd/${TOPOD_STANDALONE_POSIX_EXECUTABLE}"`
  const baseDir = remoteDirname(spec.remoteInstallDir, host)
  // Tighten only the managed root, never an unrelated custom-slot parent.
  const privateDirs = [
    ...(remoteBasename(baseDir, host) === RELAY_REMOTE_DIR ? [quotePosixShell(baseDir)] : []),
    dir
  ]
  // Capture in the launching shell; detached subshell variables do not return here.
  const recordSession = detach === 'nohup' && recordsTopodLaunchSshSession(host)
  const launchEnv = [
    `TOPO_VERSION=${quotePosixShell(spec.fullVersion)}`,
    'TOPO_USER_DATA="$topod_ud"',
    ...topodManagedLaunchEnv(spec).map(([name, value]) => `${name}=${quotePosixShell(value)}`)
  ]
  const selectRt = selectTopodSlotRuntimeCommand(host, spec.remoteInstallDir, spec.nodePath, {
    dirVar: 'topod_sd'
  })
  return [
    `topod_sd=${quotePosixShell(spec.remoteInstallDir.replace(/\/+$/, '') || '/')}; topod_ud=${quotePosixShell(spec.userDataDir.replace(/\/+$/, '') || '/')}; topod_pid="$topod_sd/${TOPOD_PID_FILENAME}"; topod_pick_rt() { ${selectRt}; };`,
    buildCompactSlotLaunchGuard(host, spec),
    `topod_wait_exec() { ${posixWaitForSlotExecCommand('"$1"')} }; { chmod 700 ${privateDirs.join(' ')} 2>/dev/null || :; } && cd ${dir} && topod_pick_rt &&`,
    `if [ -x ${standalone} ]; then topod_launch_entry=; topod_launch_v8_flags=; else topod_launch_entry=${entry}; topod_launch_v8_flags=${quotePosixShell(TOPOD_RUNTIME_V8_FLAGS)}; fi &&`,
    '{ topod_lock_claim "$topod_ldir" || topod_guard_abort; } &&',
    // Atomically stage and replace boot ownership markers before truncating readiness or spawning, restoring original data-root marker on failure.
    '{ if [ -n "$topod_lboot" ]; then topod_dbt="$topod_data_boot.tmp.$$"; topod_pbt="$topod_pid-boot.tmp.$$"; topod_dbb="$topod_data_boot.bak.$$"; ' +
      'mkdir -p "$topod_ud" 2>/dev/null && [ ! -d "$topod_data_boot" ] && [ ! -d "$topod_pid-boot" ] && { [ ! -e "$topod_data_boot" ] || ln "$topod_data_boot" "$topod_dbb" 2>/dev/null || cp -p "$topod_data_boot" "$topod_dbb" 2>/dev/null; } && ' +
      'printf "%s\\n" "$topod_lboot" > "$topod_dbt" 2>/dev/null && printf "%s\\n%s\\n%s\\n" "$topod_lboot" "$topod_lmid" "${topod_flk:+pre:$topod_flk}" > "$topod_pbt" 2>/dev/null && ' +
      'command mv -f "$topod_dbt" "$topod_data_boot" 2>/dev/null && ' +
      '{ { command mv -f "$topod_pbt" "$topod_pid-boot" 2>/dev/null && { rm -f "$topod_dbb" 2>/dev/null || :; }; } || { if [ -e "$topod_dbb" ]; then command mv -f "$topod_dbb" "$topod_data_boot" 2>/dev/null; else rm -f "$topod_data_boot" 2>/dev/null; fi; false; }; }; ' +
      'else rm -f "$topod_pid-boot" "$topod_data_boot" 2>/dev/null; fi; } &&',
    `: > ${readiness} && chmod 600 ${readiness} && { chmod 600 ${pidFile} ${log} 2>/dev/null || :; } && rm -f ${quotePosixShell(TOPOD_STOP_REQUEST_FILENAME)} || exit 1;`,
    // Record the launching machine right before spawning; absent boot_id on macOS leaves it empty.
    `{ ${TOPOD_LAUNCH_MACHINE_COMMAND};}>"$topod_pid${TOPOD_PID_MACHINE_FILENAME.slice(TOPOD_PID_FILENAME.length)}" 2>/dev/null;`,
    ...(recordSession ? [captureTopodLaunchSshSessionCommand()] : []),
    ...authSock.sync,
    // A failed write must not leave the previous run's PID to be judged instead (#51014). Not in the
    // && chain: nohup backgrounds that whole chain, where this would race the PID write below.
    `rm -f ${pidFile};`,
    ...(detach === 'setsid'
      ? setsidLaunchTail(spec, readiness, log, pidFile, launchEnv, hostEnv)
      : [
          // Open redirects under 077 before restoring daemon login umask; child clears pre:flock while holding FD 9, then closes FD 9 before exec.
          `{ trap - EXIT INT TERM && topod_fin_boot && exec 9>&- && umask "$topod_login_umask" && ${PRESERVE_STRIPPED_BUN_CA_POLICY_SH} && unset BUN_BE_BUN BUN_OPTIONS &&`,
          ...authSock.exportEnv,
          ...launchEnv,
          // exec keeps $! equal to runtime PID; in-place launcher loading also preserves older clients’ argv checks.
          'exec nohup "$topod_runtime" $topod_runtime_flags $topod_launch_v8_flags ${topod_launch_entry:+"$topod_launch_entry"}',
          `--json --bind ${quotePosixShell(spec.bindHost)} --port ${String(spec.port)};`,
          `} > ${readiness} 2>> ${log} < /dev/null & topod_bg=$!; printf "%s\\n%s\\n" ${TOPOD_LAUNCH_SPAWNED_MARKER} "$topod_bg";`,
          `if ${writeTopodPidAtomicallyCommand('"$topod_bg"', '$topod_pid')}; then {`,
          'topod_wait_exec "$topod_bg";',
          ...(recordSession
            ? [`${writeTopodLaunchSshSessionCommand(host, spec.userDataDir)} &&`]
            : []),
          `cat ${pidFile}; }; else topod_wait_exec "$topod_bg"; false; fi`
        ])
  ].join(' ')
}

// Any stripped BUN_OPTIONS sets the boolean skip signal without shell flag matching.
const PRESERVE_STRIPPED_BUN_CA_POLICY_SH =
  '{ [ -z "${BUN_OPTIONS:-}" ] || export TOPO_OS_CA_POLICY_SET=1; }'

/** setsid -f exits its parent, so the exec child records $$; BusyBox uses background setsid without -f. */
function setsidLaunchTail(
  spec: TopodLaunchSpec,
  readiness: string,
  log: string,
  pidFile: string,
  launchEnv: readonly string[],
  hostEnv: readonly TopodLaunchEnvEntry[]
): string[] {
  return [
    'topod_attempt="$(date +%s).$$"; topod_ticket="$topod_llock.ticket.$topod_attempt"; topod_spid="$topod_llock.spid.$topod_attempt"; rm -f "$topod_spid" "$topod_spid.tmp" 2>/dev/null; : > "$topod_ticket" || exit 1;',
    ...launchEnv,
    // Only WSL setsid launches receive this marker.
    `${TOPOD_WSL_HOST_ENV}=1`,
    ...hostEnv.map(launchEnvAssignment),
    'sh -c \'topod_detach() { if setsid -f true >/dev/null 2>&1; then setsid -f "$@"; ' +
      'else setsid "$@" & fi; }; topod_detach "$@"\' topod-detach',
    // Detached child writes its PID, finalizes .topod-pid-boot while still holding FD 9, then closes FD 9 before exec.
    'sh -c \'[ -e "$3" ] || exit 1; echo $$ > "$1.tmp" && mv -f "$1.tmp" "$1" && [ -e "$3" ] && ' +
      '{ [ -z "$4" ] || [ "$6" != flock ] || { printf "%s\\n%s\\n" "$4" "$5" > "$7.tmp.$$" 2>/dev/null && command mv -f "$7.tmp.$$" "$7" 2>/dev/null || { rm -f "$7.tmp.$$" 2>/dev/null; false; }; }; } && ' +
      'exec 9>&- && umask "$2" && shift 7 && ' +
      `${PRESERVE_STRIPPED_BUN_CA_POLICY_SH} && unset BUN_BE_BUN BUN_OPTIONS && exec "$@"' topod-launch "$topod_spid"`,
    '"$topod_login_umask" "$topod_ticket" "$topod_lboot" "$topod_lmid" "$topod_flk" "$topod_pid-boot" "$topod_runtime" $topod_runtime_flags $topod_launch_v8_flags ${topod_launch_entry:+"$topod_launch_entry"}',
    `--json --bind ${quotePosixShell(spec.bindHost)} --port ${String(spec.port)} > ${readiness} 2>> ${log} < /dev/null && { printf "%s\\n" ${TOPOD_LAUNCH_SPAWNED_MARKER};`,
    'topod_send=$(($(date +%s) + 5)); while [ ! -s "$topod_spid" ] && [ "$(date +%s)" -lt "$topod_send" ]; do sleep "${topod_wstep:-0.05}"; done; ' +
      'if [ ! -s "$topod_spid" ]; then rm -f "$topod_ticket" 2>/dev/null; sleep 0.05 2>/dev/null || :; ' +
      'topod_bg=$(cat "$topod_spid" 2>/dev/null); rm -f "$topod_spid" 2>/dev/null; ' +
      `case "$topod_bg" in "" | *[!0-9]* ) ;; * ) printf "%s\\n%s\\n" ${TOPOD_LAUNCH_SPAWNED_MARKER} "$topod_bg"; topod_wait_exec "$topod_bg" ;; esac; false; ` +
      'else topod_bg=$(cat "$topod_spid" 2>/dev/null); rm -f "$topod_spid" 2>/dev/null; ' +
      `case "$topod_bg" in "" | *[!0-9]* ) rm -f "$topod_ticket" 2>/dev/null; false;; ` +
      `* ) printf "%s\\n%s\\n" ${TOPOD_LAUNCH_SPAWNED_MARKER} "$topod_bg"; if ${writeTopodPidAtomicallyCommand('"$topod_bg"', '$topod_pid')}; then topod_wait_exec "$topod_bg" && { rm -f "$topod_ticket" 2>/dev/null; cat ${pidFile}; }; ` +
      'else topod_wait_exec "$topod_bg"; rm -f "$topod_ticket" 2>/dev/null; false; fi;; esac; fi; }'
  ]
}

function launchEnvAssignment([name, value, mode]: TopodLaunchEnvEntry): string {
  if (mode !== 'keep-existing') {
    return `${assertEnvName(name)}=${quotePosixShell(value)}`
  }
  // Inside "${NAME:-default}" quotes are literal, so only quote-free defaults are expressible.
  if (!/^[A-Za-z0-9._=:,/-]+$/.test(value)) {
    throw new Error(`topod_launch_env_default_invalid:${name}`)
  }
  return `${assertEnvName(name)}="\${${name}:-${value}}"`
}

function assertEnvName(name: string): string {
  if (!/^[A-Z_][A-Z0-9_]*$/.test(name)) {
    throw new Error(`topod_launch_env_name_invalid:${name}`)
  }
  return name
}

export function readTopodReadinessCommand(
  host: RemoteHostPlatform,
  remoteInstallDir: string
): string {
  assertPosixHost(host)
  const readiness = quotePosixShell(
    joinRemotePath(host, remoteInstallDir, TOPOD_READINESS_FILENAME)
  )
  return `head -c ${TOPOD_READINESS_MAX_BYTES + 1} ${readiness} 2>/dev/null || true`
}

/** LIVE/DEAD/UNKNOWN distinguish proven state from missing/denied identity probes.
 * No PID or readiness file means NEVER_LAUNCHED, which also proves this slot has no process. */
export function topodLivenessProbeCommand(
  host: RemoteHostPlatform,
  remoteInstallDir: string
): string {
  if (isWindowsRemoteHost(host)) {
    return topodWindowsSlotOpCommand(host, remoteInstallDir, 'liveness', [remoteInstallDir])
  }
  const pidFile = quotePosixShell(joinRemotePath(host, remoteInstallDir, TOPOD_PID_FILENAME))
  const readiness = quotePosixShell(
    joinRemotePath(host, remoteInstallDir, TOPOD_READINESS_FILENAME)
  )
  const launcher = quotePosixShell(joinRemotePath(host, remoteInstallDir, TOPOD_LAUNCHER_FILENAME))
  const server = quotePosixShell(
    joinRemotePath(host, remoteInstallDir, TOPOD_SERVER_ENTRY_FILENAME)
  )
  const standalone = quotePosixShell(
    joinRemotePath(host, remoteInstallDir, TOPOD_STANDALONE_POSIX_EXECUTABLE)
  )
  return [
    posixProcessAliveShellFunction({ refuseUnverifiable: true }),
    posixProcessArgsShellFunction(),
    // PID reuse needs argv identity; absent ps leaves conservative liveness checks to decide.
    `topod_launcher=${launcher}; topod_server=${server}; topod_standalone=${standalone};`,
    // The probe's own shell, or the shell wrapping it, carries the slot paths in its argv; after a
    // restart either can hold the old PID. A shell elsewhere may be an older launcher's live parent.
    // Match standalone server flag `--json` so BUN_BE_BUN child workers (detached daemon/CLI) never mimic server liveness.
    'topod_reused() { { [ "$1" = "$$" ] || [ "$1" = "$PPID" ]; } && return 0; ' +
      'args=$(topod_args "$1") && [ -n "$args" ] && ' +
      'case "$args" in *"$topod_launcher"* | *"$topod_server"* | *"$topod_standalone --json"*) return 1;; *) return 0;; esac; };',
    posixSlotProcessScanShellFunction(),
    `pid=$(cat ${pidFile} 2>/dev/null);`,
    'case "$pid" in',
    `"" ) if [ -e ${pidFile} ] || [ -e ${readiness} ]; then topod_unnamed; else echo ${TOPOD_NEVER_LAUNCHED}; fi;;`,
    '*[!0-9]* ) topod_unnamed;;',
    '* ) if topod_reused "$pid"; then echo DEAD; elif topod_alive "$pid"; then echo LIVE; else echo DEAD; fi;;',
    'esac'
  ].join(' ')
}

export const TOPOD_NEVER_LAUNCHED = 'NEVER_LAUNCHED'

export type TopodLiveness = 'LIVE' | 'DEAD' | 'UNKNOWN' | typeof TOPOD_NEVER_LAUNCHED

export function parseTopodLiveness(output: string): TopodLiveness {
  const value = output.trim().split('\n').pop()?.trim()
  return value === 'LIVE' || value === 'DEAD' || value === TOPOD_NEVER_LAUNCHED ? value : 'UNKNOWN'
}

/** Only DEAD/NEVER_LAUNCHED permit lifecycle changes; UNKNOWN proves nothing. */
export function topodLivenessProvenExited(liveness: TopodLiveness): boolean {
  return liveness === 'DEAD' || liveness === TOPOD_NEVER_LAUNCHED
}

export function topodLivenessAnswerBlocksGc(output: string): boolean {
  return topodLivenessBlocksGc(parseTopodLiveness(output))
}

export function topodLivenessBlocksGc(liveness: TopodLiveness): boolean {
  return !topodLivenessProvenExited(liveness)
}

export type TopodReadinessParse =
  | { state: 'ready'; readiness: ServeReadiness }
  | { state: 'pending' }
  | { state: 'malformed'; reason: string }

/** Treat an unfinished last line as pending; polling can race a candidate stdout append. */
export function parseTopodReadinessOutput(raw: string): TopodReadinessParse {
  if (Buffer.byteLength(raw, 'utf8') > TOPOD_READINESS_MAX_BYTES) {
    return { state: 'malformed', reason: 'readiness payload exceeds the 256 KiB limit' }
  }
  const lines = raw.split('\n')
  for (const [index, line] of lines.entries()) {
    const trimmed = line.trim()
    if (!trimmed.startsWith('{')) {
      continue
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(trimmed)
    } catch {
      // Only an unterminated last line can recover from a partial write.
      return index === lines.length - 1
        ? { state: 'pending' }
        : { state: 'malformed', reason: 'readiness line is not valid JSON' }
    }
    if (typeof parsed !== 'object' || parsed === null) {
      continue
    }
    const payload = parsed as { type?: unknown }
    if (payload.type !== 'topo_server_ready') {
      return {
        state: 'malformed',
        reason: `expected an topo_server_ready line, got type=${JSON.stringify(payload.type)}`
      }
    }
    return { state: 'ready', readiness: toServeReadiness(payload as Record<string, unknown>) }
  }
  return { state: 'pending' }
}

function toServeReadiness(payload: Record<string, unknown>): ServeReadiness {
  return {
    runtimeId: typeof payload.runtimeId === 'string' ? payload.runtimeId : '',
    boundEndpoint: typeof payload.boundEndpoint === 'string' ? payload.boundEndpoint : null,
    advertisedEndpoint:
      typeof payload.advertisedEndpoint === 'string' ? payload.advertisedEndpoint : null,
    managedWslCliReconciliation:
      payload.managedWslCliReconciliation === 'pending' ||
      payload.managedWslCliReconciliation === 'failed'
        ? payload.managedWslCliReconciliation
        : 'settled',
    pairing: payload.pairing as ServeReadiness['pairing'],
    ...(payload.health ? { health: payload.health as ServeReadiness['health'] } : {})
  }
}
