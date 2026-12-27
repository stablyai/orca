// Redirect detached candidate stdout to its version directory so readiness does not hold SSH open.
import type { OrcadLaunchEnvEntry, OrcadLaunchOptions } from './orcad-host-transport'
import {
  ORCAD_LAUNCHER_FILENAME,
  ORCAD_SERVER_ENTRY_FILENAME
} from '../../../shared/remote-runtime/orcad-distribution/orcad-artifacts'
import { ORCAD_STANDALONE_POSIX_EXECUTABLE } from '../../../shared/remote-runtime/orcad-distribution/orcad-standalone-executable'
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import {
  isWindowsRemoteHost,
  joinRemotePath,
  remoteBasename,
  remoteDirname,
  type RemoteHostPlatform
} from '../../ssh/remote-host/ssh-remote-platform'
import {
  GLIBC_TUNABLES_ENV,
  HOST_MALLOC_TUNABLES,
  HOST_MALLOC_TUNABLES_ENV
} from '../../memory/host-malloc-tunables'
import { RELAY_REMOTE_DIR } from './remote-install-root'
import { ORCAD_WSL_HOST_ENV } from '../../../shared/remote-runtime/serve-supervisor/orcad-server-launch-env'
import {
  assertPosixOrcadHost as assertPosixHost,
  ORCAD_LOG_FILENAME,
  ORCAD_PID_FILENAME,
  ORCAD_LAUNCH_MACHINE_COMMAND,
  ORCAD_PID_MACHINE_FILENAME,
  ORCAD_READINESS_FILENAME,
  ORCAD_READINESS_MAX_BYTES,
  posixProcessAliveShellFunction,
  posixProcessArgsShellFunction,
  posixSlotPidReusedShellFunction
} from './orcad-remote-host-support'
import {
  ORCAD_LAUNCH_SPAWNED_MARKER,
  posixSlotProcessScanShellFunction,
  posixWaitForSlotExecCommand,
  writeOrcadPidAtomicallyCommand
} from './orcad-remote-pid-marker'
import { settleLeftoversCommand } from './orcad-loopback-owner-gone-script'
import { buildCompactSlotLaunchGuard, orcadProbeMode } from './orcad-cross-ns-probe'
import type { ServeReadiness } from '../../server/serve-readiness'
import { selectOrcadSlotRuntimeCommand } from './orcad-remote-runtime'
import { ORCAD_STOP_REQUEST_FILENAME } from '../../../shared/remote-runtime/orcad-lifecycle/orcad-stop-request'
import { orcadWindowsSlotOpCommand } from './orcad-remote-windows-node'
import {
  captureOrcadLaunchSshSessionCommand,
  recordsOrcadLaunchSshSession,
  writeOrcadLaunchSshSessionCommand
} from './orcad-launch-ssh-session'
import { orcadLaunchSshAuthSockParts } from './orcad-ssh-auth-sock'
import {
  ORCAD_E2E_IDLE_TIMEOUT_ENV,
  readOrcadE2EIdleTimeoutMs
} from '../../../shared/remote-runtime/orcad-lifecycle/orcad-idle-exit'
import { ORCAD_MANAGED_ACTIVATION_ROOT_ENV } from '../../../shared/remote-runtime/serve-supervisor/orcad-managed-launch-env'

export type OrcadLaunchSpec = {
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

/** Older orcad versions ignore these launch variables. */
export function orcadManagedLaunchEnv(
  spec: OrcadLaunchSpec,
  env: NodeJS.ProcessEnv = process.env
): [string, string][] {
  const e2eTimeout = readOrcadE2EIdleTimeoutMs(env)
  return [
    [ORCAD_MANAGED_ACTIVATION_ROOT_ENV, spec.activationRoot],
    ...(e2eTimeout === null
      ? []
      : [[ORCAD_E2E_IDLE_TIMEOUT_ENV, String(e2eTimeout)] satisfies [string, string]])
  ]
}

/** WSL without systemd kills nohup children with wsl.exe --exec; use a separate session. */
export type OrcadLaunchDetach = 'nohup' | 'setsid'

/** Halving V8's 16 MB semi-spaces saves ~30 MB idle RSS; a CLI flag because the heap cannot be resized later. */
export const ORCAD_RUNTIME_V8_FLAGS = '--max-semi-space-size=8'

/** Pass bind explicitly so launch policy cannot change with installed-version defaults. */
export function orcadLaunchCommand(
  host: RemoteHostPlatform,
  spec: OrcadLaunchSpec,
  detach: OrcadLaunchDetach = 'nohup',
  hostEnv: readonly OrcadLaunchEnvEntry[] = [],
  options: OrcadLaunchOptions = {}
): string {
  assertPosixHost(host)
  const probe = orcadProbeMode(detach === 'setsid', options.setAsideLeftovers)
  const authSock = orcadLaunchSshAuthSockParts(options.preparedSshAuthSock)
  // Relative artifact paths + single shell variables ($orcad_sd/$orcad_ud) keep long paths O(1) inside WSL command budgets.
  const dir = '"$orcad_sd"'
  const readiness = quotePosixShell(ORCAD_READINESS_FILENAME)
  const log = quotePosixShell(ORCAD_LOG_FILENAME)
  const pidFile = '"$orcad_pid"'
  const entry = `"$orcad_sd/${ORCAD_LAUNCHER_FILENAME}"`
  const standalone = `"$orcad_sd/${ORCAD_STANDALONE_POSIX_EXECUTABLE}"`
  const baseDir = remoteDirname(spec.remoteInstallDir, host)
  // Tighten only the managed root, never an unrelated custom-slot parent.
  const privateDirs = [
    ...(remoteBasename(baseDir, host) === RELAY_REMOTE_DIR ? [quotePosixShell(baseDir)] : []),
    dir
  ]
  // Capture in the launching shell; detached subshell variables do not return here.
  const recordSession = detach === 'nohup' && recordsOrcadLaunchSshSession(host)
  const launchEnv = [
    `ORCA_VERSION=${quotePosixShell(spec.fullVersion)}`,
    'ORCA_USER_DATA="$orcad_ud"',
    ...orcadManagedLaunchEnv(spec).map(([name, value]) => `${name}=${quotePosixShell(value)}`)
  ]
  const selectRt = selectOrcadSlotRuntimeCommand(host, spec.remoteInstallDir, spec.nodePath, {
    dirVar: 'orcad_sd'
  })
  return [
    `orcad_sd=${quotePosixShell(spec.remoteInstallDir.replace(/\/+$/, '') || '/')}; orcad_ud=${quotePosixShell(spec.userDataDir.replace(/\/+$/, '') || '/')}; orcad_pid="$orcad_sd/${ORCAD_PID_FILENAME}"; orcad_pick_rt() { ${selectRt}; }; orcad_launch_fail() { printf '%s\\n' "$1" >&2; exit 1; };`,
    buildCompactSlotLaunchGuard(host, spec, probe),
    `orcad_wait_exec() { ${posixWaitForSlotExecCommand('"$1"')} }; { chmod 700 ${privateDirs.join(' ')} 2>/dev/null || :; } && cd ${dir} && orcad_pick_rt &&`,
    `if [ -x ${standalone} ]; then orcad_launch_entry=; orcad_launch_v8_flags=; else orcad_launch_entry=${entry}; orcad_launch_v8_flags=${quotePosixShell(ORCAD_RUNTIME_V8_FLAGS)}; fi &&`,
    '{ orcad_lock_claim "$orcad_ldir" || orcad_guard_abort M3; } &&',
    ...(probe === 'ssh' ? [] : [settleLeftoversCommand(probe === 'wsl-set-aside')]),
    // Atomically stage and replace boot ownership markers before truncating readiness or spawning, restoring original data-root marker on failure.
    '{ if [ -n "$orcad_lboot" ]; then orcad_dbt="$orcad_data_boot.tmp.$$"; orcad_pbt="$orcad_pid-boot.tmp.$$"; orcad_dbb="$orcad_data_boot.bak.$$"; ' +
      'orcad_we=$( { mkdir -p "$orcad_ud" && { [ ! -d "$orcad_data_boot" ] || { echo "$orcad_data_boot is a directory"; false; }; } && { [ ! -d "$orcad_pid-boot" ] || { echo "$orcad_pid-boot is a directory"; false; }; } && { [ ! -e "$orcad_data_boot" ] || ln "$orcad_data_boot" "$orcad_dbb" || cp -p "$orcad_data_boot" "$orcad_dbb"; } && ' +
      'printf "%s\\n" "$orcad_lboot" > "$orcad_dbt" && printf "%s\\n%s\\n%s\\n" "$orcad_lboot" "$orcad_lmid" "${orcad_flk:+pre:$orcad_flk}" > "$orcad_pbt" && ' +
      'command mv -f "$orcad_dbt" "$orcad_data_boot" && ' +
      '{ { command mv -f "$orcad_pbt" "$orcad_pid-boot" && { rm -f "$orcad_dbb" || :; }; } || { if [ -e "$orcad_dbb" ]; then command mv -f "$orcad_dbb" "$orcad_data_boot"; else rm -f "$orcad_data_boot"; fi; false; }; }; } 2>&1 ); ' +
      'else orcad_we=$(rm -f "$orcad_pid-boot" "$orcad_data_boot" 2>&1); fi || ' +
      'orcad_launch_fail "could not write launch markers under $orcad_ud or $orcad_sd: ${orcad_we:-unknown error}"; } &&',
    `{ orcad_we=$( { : > ${readiness}; } 2>&1 ) || orcad_launch_fail "could not write $orcad_sd/${ORCAD_READINESS_FILENAME}: \${orcad_we:-unknown error}"; } && chmod 600 ${readiness} && { chmod 600 ${pidFile} ${log} 2>/dev/null || :; } && rm -f ${quotePosixShell(ORCAD_STOP_REQUEST_FILENAME)} || exit 1;`,
    // Record the launching machine right before spawning; absent boot_id on macOS leaves it empty.
    `{ ${ORCAD_LAUNCH_MACHINE_COMMAND};}>"$orcad_pid${ORCAD_PID_MACHINE_FILENAME.slice(ORCAD_PID_FILENAME.length)}" 2>/dev/null;`,
    ...(recordSession ? [captureOrcadLaunchSshSessionCommand()] : []),
    ...authSock.sync,
    // A failed write must not leave the previous run's PID to be judged instead (#51014). Not in the
    // && chain: nohup backgrounds that whole chain, where this would race the PID write below.
    `rm -f ${pidFile};`,
    ...(detach === 'setsid'
      ? setsidLaunchTail(spec, readiness, log, pidFile, launchEnv, hostEnv)
      : [
          // Open redirects under 077 before restoring daemon login umask; child clears pre:flock while holding FD 9, then closes FD 9 before exec.
          `{ trap - EXIT INT TERM && orcad_fin_boot && exec 9>&- && umask "$orcad_login_umask" && ${PRESERVE_STRIPPED_BUN_CA_POLICY_SH} && unset BUN_BE_BUN BUN_OPTIONS &&`,
          ...hostMallocTunablesParts(host),
          ...authSock.exportEnv,
          ...launchEnv,
          // exec keeps $! equal to runtime PID; in-place launcher loading also preserves older clients’ argv checks.
          'exec nohup "$orcad_runtime" $orcad_runtime_flags $orcad_launch_v8_flags ${orcad_launch_entry:+"$orcad_launch_entry"}',
          `--json --bind ${quotePosixShell(spec.bindHost)} --port ${String(spec.port)};`,
          `} > ${readiness} 2>> ${log} < /dev/null & orcad_bg=$!; printf "%s\\n%s\\n" ${ORCAD_LAUNCH_SPAWNED_MARKER} "$orcad_bg";`,
          `if ${writeOrcadPidAtomicallyCommand('"$orcad_bg"', '$orcad_pid')}; then {`,
          'orcad_wait_exec "$orcad_bg";',
          ...(recordSession
            ? [`${writeOrcadLaunchSshSessionCommand(host, spec.userDataDir)} &&`]
            : []),
          `cat ${pidFile}; }; else orcad_wait_exec "$orcad_bg"; false; fi`
        ])
  ].join(' ')
}

/** Half the memory at idle, about 14% less under load. Only a slot whose server removes the variables again may get them, or shells would inherit them. */
function hostMallocTunablesParts(host: RemoteHostPlatform): string[] {
  if (host.os !== 'linux') {
    return []
  }
  const server = `"$orcad_sd/${ORCAD_SERVER_ENTRY_FILENAME}"`
  return [
    `if [ -n "$orcad_launch_entry" ] && [ -z "\${${GLIBC_TUNABLES_ENV}+x}" ] && grep -qF ${HOST_MALLOC_TUNABLES_ENV} ${server} 2>/dev/null; then`,
    `export ${GLIBC_TUNABLES_ENV}=${HOST_MALLOC_TUNABLES} ${HOST_MALLOC_TUNABLES_ENV}=${HOST_MALLOC_TUNABLES}; fi &&`
  ]
}

// Any stripped BUN_OPTIONS sets the boolean skip signal without shell flag matching.
const PRESERVE_STRIPPED_BUN_CA_POLICY_SH =
  '{ [ -z "${BUN_OPTIONS:-}" ] || export ORCA_OS_CA_POLICY_SET=1; }'

/** setsid -f exits its parent, so the exec child records $$; BusyBox uses background setsid without -f. */
function setsidLaunchTail(
  spec: OrcadLaunchSpec,
  readiness: string,
  log: string,
  pidFile: string,
  launchEnv: readonly string[],
  hostEnv: readonly OrcadLaunchEnvEntry[]
): string[] {
  return [
    'orcad_attempt="$(date +%s).$$"; orcad_ticket="$orcad_llock.ticket.$orcad_attempt"; orcad_spid="$orcad_llock.spid.$orcad_attempt"; rm -f "$orcad_spid" "$orcad_spid.tmp" 2>/dev/null; : > "$orcad_ticket" || exit 1;',
    ...launchEnv,
    // Only WSL setsid launches receive this marker.
    `${ORCAD_WSL_HOST_ENV}=1`,
    ...hostEnv.map(launchEnvAssignment),
    'sh -c \'orcad_detach() { if setsid -f true >/dev/null 2>&1; then setsid -f "$@"; ' +
      'else setsid "$@" & fi; }; orcad_detach "$@"\' orcad-detach',
    // Detached child writes its PID, finalizes .orcad-pid-boot while still holding FD 9, then closes FD 9 before exec.
    'sh -c \'[ -e "$3" ] || exit 1; echo $$ > "$1.tmp" && mv -f "$1.tmp" "$1" && [ -e "$3" ] && ' +
      '{ [ -z "$4" ] || [ "$6" != flock ] || { printf "%s\\n%s\\n" "$4" "$5" > "$7.tmp.$$" 2>/dev/null && command mv -f "$7.tmp.$$" "$7" 2>/dev/null || { rm -f "$7.tmp.$$" 2>/dev/null; false; }; }; } && ' +
      'exec 9>&- && umask "$2" && shift 7 && ' +
      `${PRESERVE_STRIPPED_BUN_CA_POLICY_SH} && unset BUN_BE_BUN BUN_OPTIONS && exec "$@"' orcad-launch "$orcad_spid"`,
    '"$orcad_login_umask" "$orcad_ticket" "$orcad_lboot" "$orcad_lmid" "$orcad_flk" "$orcad_pid-boot" "$orcad_runtime" $orcad_runtime_flags $orcad_launch_v8_flags ${orcad_launch_entry:+"$orcad_launch_entry"}',
    `--json --bind ${quotePosixShell(spec.bindHost)} --port ${String(spec.port)} > ${readiness} 2>> ${log} < /dev/null && { printf "%s\\n" ${ORCAD_LAUNCH_SPAWNED_MARKER};`,
    'orcad_send=$(($(date +%s) + 5)); while [ ! -s "$orcad_spid" ] && [ "$(date +%s)" -lt "$orcad_send" ]; do orcad_wstep; done; ' +
      'if [ ! -s "$orcad_spid" ]; then rm -f "$orcad_ticket" 2>/dev/null; sleep 0.05 2>/dev/null || :; ' +
      'orcad_bg=$(cat "$orcad_spid" 2>/dev/null); rm -f "$orcad_spid" 2>/dev/null; ' +
      `case "$orcad_bg" in "" | *[!0-9]* ) ;; * ) printf "%s\\n%s\\n" ${ORCAD_LAUNCH_SPAWNED_MARKER} "$orcad_bg"; orcad_wait_exec "$orcad_bg" ;; esac; false; ` +
      'else orcad_bg=$(cat "$orcad_spid" 2>/dev/null); rm -f "$orcad_spid" 2>/dev/null; ' +
      `case "$orcad_bg" in "" | *[!0-9]* ) rm -f "$orcad_ticket" 2>/dev/null; false;; ` +
      `* ) printf "%s\\n%s\\n" ${ORCAD_LAUNCH_SPAWNED_MARKER} "$orcad_bg"; if ${writeOrcadPidAtomicallyCommand('"$orcad_bg"', '$orcad_pid')}; then orcad_wait_exec "$orcad_bg" && { rm -f "$orcad_ticket" 2>/dev/null; cat ${pidFile}; }; ` +
      'else orcad_wait_exec "$orcad_bg"; rm -f "$orcad_ticket" 2>/dev/null; false; fi;; esac; fi; }'
  ]
}

function launchEnvAssignment([name, value, mode]: OrcadLaunchEnvEntry): string {
  if (mode !== 'keep-existing') {
    return `${assertEnvName(name)}=${quotePosixShell(value)}`
  }
  // Inside "${NAME:-default}" quotes are literal, so only quote-free defaults are expressible.
  if (!/^[A-Za-z0-9._=:,/-]+$/.test(value)) {
    throw new Error(`orcad_launch_env_default_invalid:${name}`)
  }
  return `${assertEnvName(name)}="\${${name}:-${value}}"`
}

function assertEnvName(name: string): string {
  if (!/^[A-Z_][A-Z0-9_]*$/.test(name)) {
    throw new Error(`orcad_launch_env_name_invalid:${name}`)
  }
  return name
}

export function readOrcadReadinessCommand(
  host: RemoteHostPlatform,
  remoteInstallDir: string
): string {
  assertPosixHost(host)
  const readiness = quotePosixShell(
    joinRemotePath(host, remoteInstallDir, ORCAD_READINESS_FILENAME)
  )
  return `head -c ${ORCAD_READINESS_MAX_BYTES + 1} ${readiness} 2>/dev/null || true`
}

/** LIVE/DEAD/UNKNOWN distinguish proven state from missing/denied identity probes.
 * No PID or readiness file means NEVER_LAUNCHED, which also proves this slot has no process. */
export function orcadLivenessProbeCommand(
  host: RemoteHostPlatform,
  remoteInstallDir: string
): string {
  if (isWindowsRemoteHost(host)) {
    return orcadWindowsSlotOpCommand(host, remoteInstallDir, 'liveness', [remoteInstallDir])
  }
  const pidFile = quotePosixShell(joinRemotePath(host, remoteInstallDir, ORCAD_PID_FILENAME))
  const readiness = quotePosixShell(
    joinRemotePath(host, remoteInstallDir, ORCAD_READINESS_FILENAME)
  )
  const launcher = quotePosixShell(joinRemotePath(host, remoteInstallDir, ORCAD_LAUNCHER_FILENAME))
  const server = quotePosixShell(
    joinRemotePath(host, remoteInstallDir, ORCAD_SERVER_ENTRY_FILENAME)
  )
  const standalone = quotePosixShell(
    joinRemotePath(host, remoteInstallDir, ORCAD_STANDALONE_POSIX_EXECUTABLE)
  )
  return [
    posixProcessAliveShellFunction({ refuseUnverifiable: true }),
    posixProcessArgsShellFunction(),
    `orcad_launcher=${launcher}; orcad_server=${server}; orcad_standalone=${standalone};`,
    posixSlotPidReusedShellFunction(),
    posixSlotProcessScanShellFunction(),
    `pid=$(cat ${pidFile} 2>/dev/null);`,
    'case "$pid" in',
    `"" ) if [ -e ${pidFile} ] || [ -e ${readiness} ]; then orcad_unnamed; else echo ${ORCAD_NEVER_LAUNCHED}; fi;;`,
    '*[!0-9]* ) orcad_unnamed;;',
    '* ) if orcad_reused "$pid"; then echo DEAD; elif orcad_alive "$pid"; then echo LIVE; else echo DEAD; fi;;',
    'esac'
  ].join(' ')
}

export const ORCAD_NEVER_LAUNCHED = 'NEVER_LAUNCHED'

export type OrcadLiveness = 'LIVE' | 'DEAD' | 'UNKNOWN' | typeof ORCAD_NEVER_LAUNCHED

export function parseOrcadLiveness(output: string): OrcadLiveness {
  const value = output.trim().split('\n').pop()?.trim()
  return value === 'LIVE' || value === 'DEAD' || value === ORCAD_NEVER_LAUNCHED ? value : 'UNKNOWN'
}

/** Only DEAD/NEVER_LAUNCHED permit lifecycle changes; UNKNOWN proves nothing. */
export function orcadLivenessProvenExited(liveness: OrcadLiveness): boolean {
  return liveness === 'DEAD' || liveness === ORCAD_NEVER_LAUNCHED
}

export function orcadLivenessAnswerBlocksGc(output: string): boolean {
  return orcadLivenessBlocksGc(parseOrcadLiveness(output))
}

export function orcadLivenessBlocksGc(liveness: OrcadLiveness): boolean {
  return !orcadLivenessProvenExited(liveness)
}

export type OrcadReadinessParse =
  | { state: 'ready'; readiness: ServeReadiness }
  | { state: 'pending' }
  | { state: 'malformed'; reason: string }

/** Treat an unfinished last line as pending; polling can race a candidate stdout append. */
export function parseOrcadReadinessOutput(raw: string): OrcadReadinessParse {
  if (Buffer.byteLength(raw, 'utf8') > ORCAD_READINESS_MAX_BYTES) {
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
    if (payload.type !== 'orca_server_ready') {
      return {
        state: 'malformed',
        reason: `expected an orca_server_ready line, got type=${JSON.stringify(payload.type)}`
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
