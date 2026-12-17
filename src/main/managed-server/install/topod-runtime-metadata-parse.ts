import {
  findTransport,
  PRIMARY_RUNTIME_METADATA_FILE,
  type RuntimeMetadata
} from '../../../shared/remote-runtime/bootstrap/runtime-bootstrap'
import {
  TOPOD_LAUNCHER_FILENAME,
  TOPOD_SERVER_ENTRY_FILENAME
} from '../../../shared/remote-runtime/topod-distribution/topod-artifacts'
import { TOPOD_STANDALONE_POSIX_EXECUTABLE } from '../../../shared/remote-runtime/topod-distribution/topod-standalone-executable'
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import { TOPOD_LOCK_FILE_NAME } from '../../topod/instance-lock/topod-instance-lock'
import { joinRemotePath, type RemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'
import {
  TOPOD_PID_FILENAME,
  posixProcessAliveShellFunction,
  posixProcessArgsShellFunction
} from './topod-remote-host-support'
import {
  TOPOD_LAUNCH_REUSED_MARKER,
  posixLaunchBootIdentityAssignment,
  posixMachineIdAssignment,
  posixSlotServerArgsMatchShellFunction,
  writeTopodPidAtomicallyCommand
} from './topod-remote-pid-marker'

export const TOPOD_RUNTIME_METADATA_MAX_BYTES = 64 * 1024

export function parseEndpointPort(
  endpoint: string | null | undefined,
  options: { websocketOnly?: boolean } = {}
): number | null {
  if (!endpoint) {
    return null
  }
  try {
    const url = new URL(endpoint)
    const isWs = url.protocol === 'ws:' || url.protocol === 'wss:'
    const isHttp = url.protocol === 'http:' || url.protocol === 'https:'
    if (!isWs && (options.websocketOnly || !isHttp)) {
      return null
    }
    const port = url.port
      ? Number(url.port)
      : url.protocol === 'ws:' || url.protocol === 'http:'
        ? 80
        : 443
    return Number.isInteger(port) && port > 0 && port <= 65_535 ? port : null
  } catch {
    return null
  }
}

function isTransportEntry(value: unknown): value is RuntimeMetadata['transports'][number] {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    'kind' in value &&
    typeof value.kind === 'string' &&
    'endpoint' in value &&
    typeof value.endpoint === 'string'
  )
}

function isRuntimeMetadataRecord(value: unknown): value is RuntimeMetadata {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false
  }
  if (!('pid' in value) || typeof value.pid !== 'number') {
    return false
  }
  if ('transports' in value && value.transports !== undefined) {
    return Array.isArray(value.transports) && value.transports.every(isTransportEntry)
  }
  return 'transport' in value && isTransportEntry(value.transport)
}

/** Extracts a runtime's pid, runtimeId, and websocket port from `topo-runtime.json`. */
export function parseTopodRuntimeMetadataEndpoint(
  raw: string,
  expectedRuntimeId?: string | null
): { pid: number; port: number; runtimeId: string | null } | null {
  if (!raw.trim() || Buffer.byteLength(raw, 'utf8') > TOPOD_RUNTIME_METADATA_MAX_BYTES) {
    return null
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }
  if (!isRuntimeMetadataRecord(parsed) || !Number.isSafeInteger(parsed.pid) || parsed.pid <= 0) {
    return null
  }
  const runtimeId =
    typeof parsed.runtimeId === 'string' && parsed.runtimeId ? parsed.runtimeId : null
  if (expectedRuntimeId && runtimeId !== expectedRuntimeId) {
    return null
  }
  const ws = findTransport(parsed, 'websocket')
  const port = parseEndpointPort(ws?.endpoint, { websocketOnly: true })
  return port === null ? null : { pid: parsed.pid, port, runtimeId }
}

export function parseLaunchMarkerPid(output: string, marker: string): number | null {
  const lines = output.split(/\r?\n/u).map((line) => line.trim())
  const idx = lines.lastIndexOf(marker)
  if (idx === -1) {
    return null
  }
  const next = lines[idx + 1] ?? ''
  if (!/^[1-9]\d*$/u.test(next)) {
    return null
  }
  const pid = Number(next)
  return Number.isSafeInteger(pid) ? pid : null
}

export function parseReusedIncumbentPid(output: string): number | null {
  return parseLaunchMarkerPid(output, TOPOD_LAUNCH_REUSED_MARKER)
}

/** Shell fragment verifying that `topod_mm` (metadata mtime) and `topod.lock` match the current incarnation of `pidExpr`. */
export function posixMetadataIncarnationCheckShell(
  host: RemoteHostPlatform,
  pidExpr: string,
  lockPath: string
): string {
  return host.os === 'darwin'
    ? `topod_ls=$(TZ=UTC LC_ALL=C ps -o lstart= -p ${pidExpr} 2>/dev/null | sed 's/^ *//; s/  */ /g'); ` +
        'topod_psec=$(TZ=UTC LC_ALL=C date -j -f "%a %b %e %T %Y" "$topod_ls" +%s 2>/dev/null); ' +
        'case "$topod_mm:$topod_psec" in [0-9]*:[0-9]*) [ "$topod_mm" -ge "$((topod_psec - 1))" ] || exit 0 ;; *) exit 0 ;; esac; ' +
        `if [ -e ${lockPath} ]; then topod_lkp=$(sed -n 's/.*"pid"[[:space:]]*:[[:space:]]*\\([1-9][0-9]*\\).*/\\1/p' ${lockPath} 2>/dev/null | head -n 1); [ "$topod_lkp" = ${pidExpr} ] || exit 0; fi;`
    : 'topod_bt=$(while read -r topod_k topod_v _; do [ "$topod_k" = "btime" ] && { printf "%s" "$topod_v"; break; }; done < /proc/stat 2>/dev/null); ' +
        `topod_pt=$(topod_ps=$(cat "/proc/${pidExpr.replace(/^"|"$/gu, '')}/stat" 2>/dev/null) && printf "%s\\n" "\${topod_ps##*") "}" | { read -r _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ topod_p20 _ && printf "%s" "$topod_p20"; }); ` +
        'topod_hz=$(getconf CLK_TCK 2>/dev/null); case "$topod_hz" in "" | 0* | *[!0-9]*) topod_hz=100 ;; esac; ' +
        'case "$topod_mm:$topod_bt:$topod_pt" in [0-9]*:[0-9]*:[0-9]*) topod_psec=$((topod_bt + topod_pt / topod_hz)); [ "$topod_mm" -ge "$((topod_psec - 1))" ] || exit 0 ;; *) exit 0 ;; esac; ' +
        `if [ -e ${lockPath} ]; then ` +
        `topod_lkp=$(sed -n 's/.*"pid"[[:space:]]*:[[:space:]]*\\([1-9][0-9]*\\).*/\\1/p' ${lockPath} 2>/dev/null | head -n 1); [ "$topod_lkp" = ${pidExpr} ] || exit 0; ` +
        `topod_lkt=$(sed -n 's/.*"linuxStartTicks"[[:space:]]*:[[:space:]]*"\\([0-9]*\\)".*/\\1/p' ${lockPath} 2>/dev/null | head -n 1); [ -z "$topod_lkt" ] || [ "$topod_lkt" = "$topod_pt" ] || exit 0; ` +
        `topod_lkb=$(sed -n 's/.*"bootId"[[:space:]]*:[[:space:]]*"\\([^"]*\\)".*/\\1/p' ${lockPath} 2>/dev/null | head -n 1); topod_cb=$(cat /proc/sys/kernel/random/boot_id 2>/dev/null); [ -z "$topod_lkb" ] || { [ -n "$topod_cb" ] && [ "$topod_lkb" = "$topod_cb" ]; } || exit 0; ` +
        `topod_lkn=$(sed -n 's/.*"linuxPidNs"[[:space:]]*:[[:space:]]*"\\([^"]*\\)".*/\\1/p' ${lockPath} 2>/dev/null | head -n 1); topod_cn=$(readlink /proc/self/ns/pid 2>/dev/null); topod_cn=\${topod_cn#*:}; [ -z "$topod_lkn" ] || { [ -n "$topod_cn" ] && [ "$topod_lkn" = "$topod_cn" ]; } || exit 0; fi;`
}

/** Reads `topo-runtime.json` only after proving `pid` is a live server for this slot and its current incarnation owns the metadata snapshot. */
export function posixLiveSlotMetadataCommand(input: {
  host: RemoteHostPlatform
  userDataDir: string
  remoteInstallDir: string
  pid: number
  legacyNodePath?: string
}): string {
  const metadataPath = quotePosixShell(
    joinRemotePath(input.host, input.userDataDir, PRIMARY_RUNTIME_METADATA_FILE)
  )
  const lockPath = quotePosixShell(
    joinRemotePath(input.host, input.userDataDir, TOPOD_LOCK_FILE_NAME)
  )
  const launcher = quotePosixShell(
    joinRemotePath(input.host, input.remoteInstallDir, TOPOD_LAUNCHER_FILENAME)
  )
  const server = quotePosixShell(
    joinRemotePath(input.host, input.remoteInstallDir, TOPOD_SERVER_ENTRY_FILENAME)
  )
  const standalone = quotePosixShell(
    joinRemotePath(input.host, input.remoteInstallDir, TOPOD_STANDALONE_POSIX_EXECUTABLE)
  )
  const statStampExpr =
    input.host.os === 'darwin'
      ? `stat -f "%m:%i" ${metadataPath} 2>/dev/null`
      : `stat -c "%Y:%i" ${metadataPath} 2>/dev/null`
  const pid = String(input.pid)
  return [
    `[ -r ${metadataPath} ] || exit 0;`,
    `topod_st1=$(${statStampExpr}); [ -n "$topod_st1" ] || exit 0;`,
    `topod_raw=$(head -c ${TOPOD_RUNTIME_METADATA_MAX_BYTES + 1} ${metadataPath} 2>/dev/null) || exit 0;`,
    `topod_st2=$(${statStampExpr}); [ "$topod_st1" = "$topod_st2" ] || exit 0;`,
    'topod_mm=${topod_st1%%:*};',
    posixProcessAliveShellFunction(),
    posixProcessArgsShellFunction(),
    `topod_launcher=${launcher}; topod_server=${server}; topod_standalone=${standalone}; topod_legacy_rt=${quotePosixShell(input.legacyNodePath ?? '')};`,
    posixSlotServerArgsMatchShellFunction(),
    `topod_alive ${pid} && topod_ma=$(topod_args ${pid}) && topod_matches_args "$topod_ma" || exit 0;`,
    posixMetadataIncarnationCheckShell(input.host, pid, lockPath),
    'printf "%s\\n" "$topod_raw"'
  ].join(' ')
}

/** Repairs a missing/stale `.topod-pid` while holding the slot launch mutex and revalidating ownership. */
export function posixRepairVerifiedSlotPidCommand(input: {
  host: RemoteHostPlatform
  userDataDir: string
  remoteInstallDir: string
  pid: number
  runtimeId: string
  legacyNodePath?: string
}): string {
  const pidPath = quotePosixShell(
    joinRemotePath(input.host, input.remoteInstallDir, TOPOD_PID_FILENAME)
  )
  const metadataPath = quotePosixShell(
    joinRemotePath(input.host, input.userDataDir, PRIMARY_RUNTIME_METADATA_FILE)
  )
  const lockBase = quotePosixShell(
    joinRemotePath(input.host, input.remoteInstallDir, '.topod-launch.lock')
  )
  const launcher = quotePosixShell(
    joinRemotePath(input.host, input.remoteInstallDir, TOPOD_LAUNCHER_FILENAME)
  )
  const server = quotePosixShell(
    joinRemotePath(input.host, input.remoteInstallDir, TOPOD_SERVER_ENTRY_FILENAME)
  )
  const standalone = quotePosixShell(
    joinRemotePath(input.host, input.remoteInstallDir, TOPOD_STANDALONE_POSIX_EXECUTABLE)
  )
  const pid = String(input.pid)
  return [
    `topod_pid=${pidPath}; topod_llock=${lockBase}; topod_ldir="$topod_llock.d";`,
    `[ "$(cat "$topod_pid" 2>/dev/null)" = ${pid} ] && exit 0;`,
    posixProcessAliveShellFunction(),
    posixProcessArgsShellFunction(),
    `topod_launcher=${launcher}; topod_server=${server}; topod_standalone=${standalone}; topod_legacy_rt=${quotePosixShell(input.legacyNodePath ?? '')};`,
    posixSlotServerArgsMatchShellFunction(),
    `${posixLaunchBootIdentityAssignment(input.host)} topod_lnode=$(uname -n 2>/dev/null || :);`,
    posixMachineIdAssignment(input.host),
    'topod_lid=${topod_lmid:-$topod_lnode};',
    'topod_self_start=$(if topod_ps=$(cat "/proc/$$/stat" 2>/dev/null); then printf "%s\\n" "${topod_ps##*") "}" | { read -r _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ topod_p20 _ && printf "%s" "$topod_p20"; }; else TZ=UTC LC_ALL=C ps -o lstart= -p "$$" 2>/dev/null; fi);',
    'topod_otag=$(printf "%s" "${topod_lid:-local}_${topod_lboot:-noboot}" | tr -c "A-Za-z0-9_-" "_");',
    'topod_ofile="owner.r_${topod_otag}.$$"; topod_ltmp="$topod_llock.rtmp.${topod_otag}.$$"; topod_lheld=0; topod_flk=;',
    'trap \'rm -f "$topod_ltmp" 2>/dev/null; if [ "$topod_lheld" = 1 ]; then rm -f "$topod_ldir/$topod_ofile" 2>/dev/null; rmdir "$topod_ldir" 2>/dev/null; fi; exec 9>&- 2>/dev/null\' EXIT;',
    ...(input.host.os === 'darwin'
      ? []
      : [
          'if command -v flock >/dev/null 2>&1 && { command exec 9>>"$topod_llock.flk"; } 2>/dev/null; then topod_fe=$(LC_ALL=C flock -x -n 9 2>&1); topod_fr=$?; if [ "$topod_fr" -eq 0 ]; then topod_flk=flock; elif [ "$topod_fr" -eq 1 ] && [ -z "$topod_fe" ]; then exit 0; else exec 9>&-; fi; fi;'
        ]),
    'if mkdir "$topod_ldir" 2>/dev/null; then',
    'if ( umask 077; printf "%s\\n%s\\n%s\\n%s\\n" "$topod_lboot" "$topod_self_start" "$topod_lid" "$topod_flk" > "$topod_ltmp" ) 2>/dev/null && { ln "$topod_ltmp" "$topod_ldir/$topod_ofile" 2>/dev/null || { [ ! -e "$topod_ldir/$topod_ofile" ] && command mv "$topod_ltmp" "$topod_ldir/$topod_ofile" 2>/dev/null; }; }; then',
    'rm -f "$topod_ltmp" 2>/dev/null; topod_oc=$(ls -1 "$topod_ldir" 2>/dev/null | grep -c "^owner\\.");',
    'if [ "${topod_oc:-0}" -eq 1 ] && [ -e "$topod_ldir/$topod_ofile" ]; then topod_lheld=1;',
    `topod_rpb=$(head -n 1 "$topod_pid-boot" 2>/dev/null); topod_rm=$(head -c ${TOPOD_RUNTIME_METADATA_MAX_BYTES + 1} ${metadataPath} 2>/dev/null);`,
    'topod_rm_pid=$(printf "%s\\n" "$topod_rm" | sed -n \'s/.*"pid"[[:space:]]*:[[:space:]]*\\([1-9][0-9]*\\).*/\\1/p\' | head -n 1);',
    `if [ "$(cat "$topod_pid" 2>/dev/null)" != ${pid} ] && { [ -z "$topod_rpb" ] || [ "$topod_rpb" = "$topod_lboot" ]; } && [ "$topod_rm_pid" = ${pid} ] && printf "%s\\n" "$topod_rm" | grep -qF ${quotePosixShell(`"${input.runtimeId}"`)} && topod_alive ${pid} && topod_ma=$(topod_args ${pid}) && topod_matches_args "$topod_ma"; then`,
    `( umask 077; ${writeTopodPidAtomicallyCommand(pid, '$topod_pid')} ); fi;`,
    'else rm -f "$topod_ldir/$topod_ofile" 2>/dev/null; rmdir "$topod_ldir" 2>/dev/null; fi;',
    'else rm -f "$topod_ltmp" 2>/dev/null; rmdir "$topod_ldir" 2>/dev/null; fi; fi'
  ].join(' ')
}
