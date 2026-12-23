import {
  findTransport,
  PRIMARY_RUNTIME_METADATA_FILE,
  type RuntimeMetadata
} from '../../../shared/remote-runtime/bootstrap/runtime-bootstrap'
import {
  ORCAD_LAUNCHER_FILENAME,
  ORCAD_SERVER_ENTRY_FILENAME
} from '../../../shared/remote-runtime/orcad-distribution/orcad-artifacts'
import { ORCAD_STANDALONE_POSIX_EXECUTABLE } from '../../../shared/remote-runtime/orcad-distribution/orcad-standalone-executable'
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import { ORCAD_LOCK_FILE_NAME } from '../../orcad/instance-lock/orcad-instance-lock'
import { joinRemotePath, type RemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'
import {
  ORCAD_PID_FILENAME,
  posixProcessAliveShellFunction,
  posixProcessArgsShellFunction
} from './orcad-remote-host-support'
import {
  ORCAD_LAUNCH_REUSED_MARKER,
  posixLaunchBootIdentityAssignment,
  posixMachineIdAssignment,
  posixSlotServerArgsMatchShellFunction,
  writeOrcadPidAtomicallyCommand
} from './orcad-remote-pid-marker'
import { openPosixLockDescriptor } from './posix-lock-descriptor'

export const ORCAD_RUNTIME_METADATA_MAX_BYTES = 64 * 1024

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

/** Extracts a runtime's pid, runtimeId, and websocket port from `orca-runtime.json`. */
export function parseOrcadRuntimeMetadataEndpoint(
  raw: string,
  expectedRuntimeId?: string | null
): { pid: number; port: number; runtimeId: string | null } | null {
  if (!raw.trim() || Buffer.byteLength(raw, 'utf8') > ORCAD_RUNTIME_METADATA_MAX_BYTES) {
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
  return parseLaunchMarkerPid(output, ORCAD_LAUNCH_REUSED_MARKER)
}

/** Shell fragment verifying that `orcad_mm` (metadata mtime) and `orcad.lock` match the current incarnation of `pidExpr`. */
export function posixMetadataIncarnationCheckShell(
  host: RemoteHostPlatform,
  pidExpr: string,
  lockPath: string
): string {
  return host.os === 'darwin'
    ? `orcad_ls=$(TZ=UTC LC_ALL=C ps -o lstart= -p ${pidExpr} 2>/dev/null | sed 's/^ *//; s/  */ /g'); ` +
        'orcad_psec=$(TZ=UTC LC_ALL=C date -j -f "%a %b %e %T %Y" "$orcad_ls" +%s 2>/dev/null); ' +
        'case "$orcad_mm:$orcad_psec" in [0-9]*:[0-9]*) [ "$orcad_mm" -ge "$((orcad_psec - 1))" ] || exit 0 ;; *) exit 0 ;; esac; ' +
        `if [ -e ${lockPath} ]; then orcad_lkp=$(sed -n 's/.*"pid"[[:space:]]*:[[:space:]]*\\([1-9][0-9]*\\).*/\\1/p' ${lockPath} 2>/dev/null | head -n 1); [ "$orcad_lkp" = ${pidExpr} ] || exit 0; fi;`
    : 'orcad_bt=$(while read -r orcad_k orcad_v _; do [ "$orcad_k" = "btime" ] && { printf "%s" "$orcad_v"; break; }; done < /proc/stat 2>/dev/null); ' +
        `orcad_pt=$(orcad_ps=$(cat "/proc/${pidExpr.replace(/^"|"$/gu, '')}/stat" 2>/dev/null) && printf "%s\\n" "\${orcad_ps##*") "}" | { read -r _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ orcad_p20 _ && printf "%s" "$orcad_p20"; }); ` +
        'orcad_hz=$(getconf CLK_TCK 2>/dev/null); case "$orcad_hz" in "" | 0* | *[!0-9]*) orcad_hz=100 ;; esac; ' +
        'case "$orcad_mm:$orcad_bt:$orcad_pt" in [0-9]*:[0-9]*:[0-9]*) orcad_psec=$((orcad_bt + orcad_pt / orcad_hz)); [ "$orcad_mm" -ge "$((orcad_psec - 1))" ] || exit 0 ;; *) exit 0 ;; esac; ' +
        `if [ -e ${lockPath} ]; then ` +
        `orcad_lkp=$(sed -n 's/.*"pid"[[:space:]]*:[[:space:]]*\\([1-9][0-9]*\\).*/\\1/p' ${lockPath} 2>/dev/null | head -n 1); [ "$orcad_lkp" = ${pidExpr} ] || exit 0; ` +
        `orcad_lkt=$(sed -n 's/.*"linuxStartTicks"[[:space:]]*:[[:space:]]*"\\([0-9]*\\)".*/\\1/p' ${lockPath} 2>/dev/null | head -n 1); [ -z "$orcad_lkt" ] || [ "$orcad_lkt" = "$orcad_pt" ] || exit 0; ` +
        `orcad_lkb=$(sed -n 's/.*"bootId"[[:space:]]*:[[:space:]]*"\\([^"]*\\)".*/\\1/p' ${lockPath} 2>/dev/null | head -n 1); orcad_cb=$(cat /proc/sys/kernel/random/boot_id 2>/dev/null); [ -z "$orcad_lkb" ] || { [ -n "$orcad_cb" ] && [ "$orcad_lkb" = "$orcad_cb" ]; } || exit 0; ` +
        `orcad_lkn=$(sed -n 's/.*"linuxPidNs"[[:space:]]*:[[:space:]]*"\\([^"]*\\)".*/\\1/p' ${lockPath} 2>/dev/null | head -n 1); orcad_cn=$(readlink /proc/self/ns/pid 2>/dev/null); orcad_cn=\${orcad_cn#*:}; [ -z "$orcad_lkn" ] || { [ -n "$orcad_cn" ] && [ "$orcad_lkn" = "$orcad_cn" ]; } || exit 0; fi;`
}

/** Reads `orca-runtime.json` only after proving `pid` is a live server for this slot and its current incarnation owns the metadata snapshot. */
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
    joinRemotePath(input.host, input.userDataDir, ORCAD_LOCK_FILE_NAME)
  )
  const launcher = quotePosixShell(
    joinRemotePath(input.host, input.remoteInstallDir, ORCAD_LAUNCHER_FILENAME)
  )
  const server = quotePosixShell(
    joinRemotePath(input.host, input.remoteInstallDir, ORCAD_SERVER_ENTRY_FILENAME)
  )
  const standalone = quotePosixShell(
    joinRemotePath(input.host, input.remoteInstallDir, ORCAD_STANDALONE_POSIX_EXECUTABLE)
  )
  const statStampExpr =
    input.host.os === 'darwin'
      ? `stat -f "%m:%i" ${metadataPath} 2>/dev/null`
      : `stat -c "%Y:%i" ${metadataPath} 2>/dev/null`
  const pid = String(input.pid)
  return [
    `[ -r ${metadataPath} ] || exit 0;`,
    `orcad_st1=$(${statStampExpr}); [ -n "$orcad_st1" ] || exit 0;`,
    `orcad_raw=$(head -c ${ORCAD_RUNTIME_METADATA_MAX_BYTES + 1} ${metadataPath} 2>/dev/null) || exit 0;`,
    `orcad_st2=$(${statStampExpr}); [ "$orcad_st1" = "$orcad_st2" ] || exit 0;`,
    'orcad_mm=${orcad_st1%%:*};',
    posixProcessAliveShellFunction(),
    posixProcessArgsShellFunction(),
    `orcad_launcher=${launcher}; orcad_server=${server}; orcad_standalone=${standalone}; orcad_legacy_rt=${quotePosixShell(input.legacyNodePath ?? '')};`,
    posixSlotServerArgsMatchShellFunction(),
    `orcad_alive ${pid} && orcad_ma=$(orcad_args ${pid}) && orcad_matches_args "$orcad_ma" || exit 0;`,
    posixMetadataIncarnationCheckShell(input.host, pid, lockPath),
    'printf "%s\\n" "$orcad_raw"'
  ].join(' ')
}

/** Repairs a missing/stale `.orcad-pid` while holding the slot launch mutex and revalidating ownership. */
export function posixRepairVerifiedSlotPidCommand(input: {
  host: RemoteHostPlatform
  userDataDir: string
  remoteInstallDir: string
  pid: number
  runtimeId: string
  legacyNodePath?: string
}): string {
  const pidPath = quotePosixShell(
    joinRemotePath(input.host, input.remoteInstallDir, ORCAD_PID_FILENAME)
  )
  const metadataPath = quotePosixShell(
    joinRemotePath(input.host, input.userDataDir, PRIMARY_RUNTIME_METADATA_FILE)
  )
  const lockBase = quotePosixShell(
    joinRemotePath(input.host, input.remoteInstallDir, '.orcad-launch.lock')
  )
  const launcher = quotePosixShell(
    joinRemotePath(input.host, input.remoteInstallDir, ORCAD_LAUNCHER_FILENAME)
  )
  const server = quotePosixShell(
    joinRemotePath(input.host, input.remoteInstallDir, ORCAD_SERVER_ENTRY_FILENAME)
  )
  const standalone = quotePosixShell(
    joinRemotePath(input.host, input.remoteInstallDir, ORCAD_STANDALONE_POSIX_EXECUTABLE)
  )
  const pid = String(input.pid)
  return [
    `orcad_pid=${pidPath}; orcad_llock=${lockBase}; orcad_ldir="$orcad_llock.d";`,
    `[ "$(cat "$orcad_pid" 2>/dev/null)" = ${pid} ] && exit 0;`,
    posixProcessAliveShellFunction(),
    posixProcessArgsShellFunction(),
    `orcad_launcher=${launcher}; orcad_server=${server}; orcad_standalone=${standalone}; orcad_legacy_rt=${quotePosixShell(input.legacyNodePath ?? '')};`,
    posixSlotServerArgsMatchShellFunction(),
    `${posixLaunchBootIdentityAssignment(input.host)} orcad_lnode=$(uname -n 2>/dev/null || :);`,
    posixMachineIdAssignment(input.host),
    'orcad_lid=${orcad_lmid:-$orcad_lnode};',
    'orcad_self_start=$(if orcad_ps=$(cat "/proc/$$/stat" 2>/dev/null); then printf "%s\\n" "${orcad_ps##*") "}" | { read -r _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ orcad_p20 _ && printf "%s" "$orcad_p20"; }; else TZ=UTC LC_ALL=C ps -o lstart= -p "$$" 2>/dev/null; fi);',
    'orcad_otag=$(printf "%s" "${orcad_lid:-local}_${orcad_lboot:-noboot}" | tr -c "A-Za-z0-9_-" "_");',
    'orcad_ofile="owner.r_${orcad_otag}.$$"; orcad_ltmp="$orcad_llock.rtmp.${orcad_otag}.$$"; orcad_lheld=0; orcad_flk=;',
    'trap \'rm -f "$orcad_ltmp" 2>/dev/null; if [ "$orcad_lheld" = 1 ]; then rm -f "$orcad_ldir/$orcad_ofile" 2>/dev/null; rmdir "$orcad_ldir" 2>/dev/null; fi; exec 9>&- 2>/dev/null\' EXIT;',
    ...(input.host.os === 'darwin'
      ? []
      : [
          `if command -v flock >/dev/null 2>&1 && ${openPosixLockDescriptor(9, '>>', '"$orcad_llock.flk"')}; then orcad_fe=$(LC_ALL=C flock -x -n 9 2>&1); orcad_fr=$?; if [ "$orcad_fr" -eq 0 ]; then orcad_flk=flock; elif [ "$orcad_fr" -eq 1 ] && [ -z "$orcad_fe" ]; then exit 0; else exec 9>&-; fi; fi;`
        ]),
    'if mkdir "$orcad_ldir" 2>/dev/null; then',
    'if ( umask 077; printf "%s\\n%s\\n%s\\n%s\\n" "$orcad_lboot" "$orcad_self_start" "$orcad_lid" "$orcad_flk" > "$orcad_ltmp" ) 2>/dev/null && { ln "$orcad_ltmp" "$orcad_ldir/$orcad_ofile" 2>/dev/null || { [ ! -e "$orcad_ldir/$orcad_ofile" ] && command mv "$orcad_ltmp" "$orcad_ldir/$orcad_ofile" 2>/dev/null; }; }; then',
    'rm -f "$orcad_ltmp" 2>/dev/null; orcad_oc=$(ls -1 "$orcad_ldir" 2>/dev/null | grep -c "^owner\\.");',
    'if [ "${orcad_oc:-0}" -eq 1 ] && [ -e "$orcad_ldir/$orcad_ofile" ]; then orcad_lheld=1;',
    `orcad_rpb=$(head -n 1 "$orcad_pid-boot" 2>/dev/null); orcad_rm=$(head -c ${ORCAD_RUNTIME_METADATA_MAX_BYTES + 1} ${metadataPath} 2>/dev/null);`,
    'orcad_rm_pid=$(printf "%s\\n" "$orcad_rm" | sed -n \'s/.*"pid"[[:space:]]*:[[:space:]]*\\([1-9][0-9]*\\).*/\\1/p\' | head -n 1);',
    `if [ "$(cat "$orcad_pid" 2>/dev/null)" != ${pid} ] && { [ -z "$orcad_rpb" ] || [ "$orcad_rpb" = "$orcad_lboot" ]; } && [ "$orcad_rm_pid" = ${pid} ] && printf "%s\\n" "$orcad_rm" | grep -qF ${quotePosixShell(`"${input.runtimeId}"`)} && orcad_alive ${pid} && orcad_ma=$(orcad_args ${pid}) && orcad_matches_args "$orcad_ma"; then`,
    `( umask 077; ${writeOrcadPidAtomicallyCommand(pid, '$orcad_pid')} ); fi;`,
    'else rm -f "$orcad_ldir/$orcad_ofile" 2>/dev/null; rmdir "$orcad_ldir" 2>/dev/null; fi;',
    'else rm -f "$orcad_ltmp" 2>/dev/null; rmdir "$orcad_ldir" 2>/dev/null; fi; fi'
  ].join(' ')
}
