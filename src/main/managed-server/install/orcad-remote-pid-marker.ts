import { ORCAD_BUN_RUNTIME_FILENAME } from '../../../shared/remote-runtime/orcad-distribution/orcad-artifacts'
import { PRIMARY_RUNTIME_METADATA_FILE } from '../../../shared/remote-runtime/bootstrap/runtime-bootstrap'
import { E2EE_KEYPAIR_FILENAME } from '../../../shared/remote-runtime/host-store/runtime-e2ee-keypair-file'
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import type { RemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'
import { ORCAD_LOCK_FILE_NAME } from '../../orcad/instance-lock/orcad-instance-lock'
import { HOST_INSTALLATION_FILENAME } from '../../runtime/hosts/platform-probe/host-descriptor'
import { DEVICE_REGISTRY_FILENAME } from '../../runtime/rpc/server/pairing/mobile-pairing-files'
import {
  ORCAD_LAUNCH_MACHINE_COMMAND,
  ORCAD_PID_FILENAME,
  ORCAD_PID_MACHINE_FILENAME,
  ORCAD_READINESS_MAX_BYTES,
  POSIX_NO_SUCH_PROCESS_CASE,
  posixProcessAliveShellFunction,
  posixProcessArgsShellFunction
} from './orcad-remote-host-support'
import { posixCurrentBootIdentityAssignment } from './remote-install-lock-boot-identity'
import { posixEndedPidNamespaceShellFunction } from './orcad-ended-pid-namespace-shell'
import { ORCAD_PROBE_ANSWERS, posixRelaunchProbeVerdictCases } from './orcad-relaunch-probe-verdict'

// A slot's PID marker can be empty or garbled after a crash; these shell pieces write it safely and judge it fail-closed (#51014).

/** Shell that records `value` at `path` via temp file and rename, so an interrupted write leaves no empty marker. */
export function writeOrcadPidAtomicallyCommand(value: string, path: string): string {
  return `{ echo ${value} > "${path}.tmp.$$" && mv -f "${path}.tmp.$$" "${path}" || { rm -f "${path}.tmp.$$"; false; }; }`
}

/** Defines `orcad_slot_busy L S [B]` (0 another process's argv names an entry, 1 none, 2 unprovable) and `orcad_unnamed`. */
export function posixSlotProcessScanShellFunction(): string {
  // The glob expands before this shell forks a reader, so only $$ and $PPID can be the probe.
  // A listed process whose argv cannot be read may run the slot, so it is unprovable, not absent.
  const viaProc =
    'for orcad_sp in /proc/[0-9]*; do orcad_sp=${orcad_sp#/proc/}; ' +
    '{ [ "$orcad_sp" = "$$" ] || [ "$orcad_sp" = "$PPID" ]; } && continue; ' +
    'orcad_sa=$(tr "\\000" " " 2>/dev/null < "/proc/$orcad_sp/cmdline") || ' +
    '{ [ -e "/proc/$orcad_sp" ] && return 2; continue; }; ' +
    'case "$orcad_sa" in *"$1"* | *"$2"*) return 0;; esac; ' +
    // Standalone Bun slots also run BUN_BE_BUN children (detached PTY daemon, CLI); match the server flag.
    'if [ -n "$3" ]; then case "$orcad_sa" in *"$3 --json"*) return 0;; esac; fi; done; return 1;'
  // A subshell that has not exec'd ps yet carries this shell's argv, so skip this shell's children.
  // The match is printed, not exited on, so no shell's last-pipeline-stage semantics matter.
  const viaPs =
    'orcad_sl=$(ps -A -ww -o pid= -o ppid= -o args= 2>/dev/null) && [ -n "$orcad_sl" ] || return 2; ' +
    'orcad_sm=$(printf "%s\\n" "$orcad_sl" | while read -r orcad_sp orcad_spp orcad_sa; do ' +
    '{ [ "$orcad_sp" = "$$" ] || [ "$orcad_sp" = "$PPID" ] || [ "$orcad_spp" = "$$" ]; } && continue; ' +
    // The leading "(" keeps older bash parsers from closing $( at the pattern's ")".
    'case "$orcad_sa" in (*"$1"* | *"$2"*) echo busy; break;; esac; ' +
    'if [ -n "$3" ]; then case "$orcad_sa" in (*"$3 --json"*) echo busy; break;; esac; fi; done); ' +
    '[ -n "$orcad_sm" ] && return 0; return 1;'
  return (
    `orcad_slot_busy() { if [ -r /proc/self/cmdline ]; then ${viaProc} fi; ${viaPs} }; ` +
    // A marker naming no PID is stale only when no process runs this slot.
    'orcad_unnamed() { orcad_slot_busy "$orcad_launcher" "$orcad_server" "$orcad_standalone"; ' +
    'case $? in 1) echo DEAD;; *) echo UNKNOWN;; esac; };'
  )
}

/** Marker line printed before the incumbent PID when a launch reuses an already-running slot process (#59592). */
export const ORCAD_LAUNCH_REUSED_MARKER = 'ORCAD_LAUNCH_REUSED'
/** Marker line printed before exiting nonzero when the launch guard aborts before spawning any process (#59592). */
export const ORCAD_LAUNCH_BLOCKED_MARKER = 'ORCAD_LAUNCH_BLOCKED'
/** Key of the line after that marker naming the refusing check, a short code that `describeOrcadLaunchBlocked` spells out. */
export const ORCAD_LAUNCH_BLOCKED_REASON_KEY = 'ORCAD_LAUNCH_BLOCKED_REASON'
/** Marker line printed immediately after this launch attempt spawns a candidate process (#59592). */
export const ORCAD_LAUNCH_SPAWNED_MARKER = 'ORCAD_LAUNCH_SPAWNED'

/** Defines `orcad_matches_args ARGS` verifying strict server argv boundaries (never shells or probes mentioning the path). */
export function posixSlotServerArgsMatchShellFunction(): string {
  return (
    'orcad_matches_args() { orcad_s=$1; ' +
    'while :; do case "$orcad_s" in " "* | "\t"*) orcad_s=${orcad_s#?} ;; *) break ;; esac; done; ' +
    '[ -n "$orcad_s" ] || return 1; ' +
    'for orcad_f in --json --bind --port; do ' +
    'case "$orcad_s" in "$orcad_standalone $orcad_f" | "$orcad_standalone $orcad_f "*) return 0 ;; esac; done; ' +
    'orcad_pre=; ' +
    'for orcad_e in "$orcad_launcher" "$orcad_server"; do for orcad_f in --json --bind --port; do ' +
    'case "$orcad_s" in *" $orcad_e $orcad_f" | *" $orcad_e $orcad_f "*) orcad_pre=${orcad_s%%" $orcad_e $orcad_f"*}; break 2 ;; esac; done; done; ' +
    '[ -n "$orcad_pre" ] || return 1; ' +
    // Strip trailing runtime --flags from the end so paths containing " -- " (e.g. "/home/dev -- work/.../node") stay intact.
    'orcad_rt=$orcad_pre; while :; do case "$orcad_rt" in ' +
    '*" --"*) orcad_tail=${orcad_rt##*" "}; case "$orcad_tail" in ' +
    '--*) case "$orcad_tail" in */* | *\'"\'* | *"\'"* | *";"* | *"*"* | *"?"* | *"["*) break ;; ' +
    '*) orcad_rt=${orcad_rt%" $orcad_tail"} ;; esac ;; *) break ;; esac ;; *) break ;; esac; done; ' +
    'case "$orcad_rt" in "") return 1 ;; /*) [ -x "$orcad_rt" ] || case "$orcad_rt" in *\'"\'* | *";"* | *"|"* | *"&"* | *" -"* | *" /"*) return 1 ;; esac ;; *" "* | *"\t"*) return 1 ;; esac; ' +
    'if { [ -n "${orcad_runtime:-}" ] && [ "$orcad_rt" = "$orcad_runtime" ]; } || { [ -n "${orcad_legacy_rt:-}" ] && [ "$orcad_rt" = "$orcad_legacy_rt" ]; }; then return 0; fi; ' +
    `case "\${orcad_rt##*/}" in node | node[0-9.]* | nodejs | bun | bun[0-9.]* | ${ORCAD_BUN_RUNTIME_FILENAME} | electron) return 0;; *) return 1;; esac; };`
  )
}

/** Defines `orcad_slot_live_pid`: 0 found (`orcad_live_pid`), 1 confirmed none, 2 inconclusive, 3 a matching server another UID owns (kill -0 EPERM). */
export function posixSlotLivePidShellFunction(): string {
  // Under hidepid=1 or shared hosts only processes whose UID can own this slot (or unverifiable UID) make unreadable /proc cmdline inconclusive.
  const procOwnFn =
    'orcad_proc_own() { orcad_pid_state "$1"; [ $? -ne 1 ] || return 1; orcad_puid=$(stat -c %u "/proc/$1" 2>/dev/null); ' +
    '[ -z "$orcad_puid" ] || [ -z "$orcad_suid" ] || [ "$orcad_puid" = "$orcad_suid" ] || { [ -n "$orcad_puid_pid" ] && [ "$orcad_puid" = "$orcad_puid_pid" ]; }; }; '
  // Prefer one `ps` snapshot (O(1) spawns on busy hosts), falling back to raw /proc if `ps` truncates argv despite -ww, and checking raw /proc cmdline for Unicode paths (#65477).
  const viaPs =
    'orcad_sl=$(ps -A -ww -o pid= -o ppid= -o args= 2>/dev/null) || orcad_sl=; ' +
    'if [ -n "$orcad_sl" ] && [ -r "/proc/$$/cmdline" ]; then orcad_scl=$(tr "\\000" " " 2>/dev/null < "/proc/$$/cmdline"); orcad_sps=$(ps -ww -o args= -p "$$" 2>/dev/null); [ "${#orcad_sps}" -lt "$(( ${#orcad_scl} - 4 ))" ] && orcad_sl=; fi; ' +
    'if [ -n "$orcad_sl" ]; then ' +
    'orcad_ps_res=$(printf "%s\\n" "$orcad_sl" | { orcad_ps_hit=0; while read -r orcad_sp orcad_spp orcad_sa; do ' +
    '{ [ "$orcad_sp" = "$$" ] || [ "$orcad_sp" = "$PPID" ] || [ "$orcad_spp" = "$$" ]; } && continue; ' +
    'if orcad_matches_args "$orcad_sa"; then ' +
    'orcad_pid_state "$orcad_sp"; case $? in (0) printf "PID:%s\\n" "$orcad_sp"; orcad_ps_hit=1; break;; (2) printf "EPERM\\n"; orcad_ps_hit=1; break;; esac; fi; ' +
    'case "$orcad_sa" in (\\[?*) if [ -e "/proc/$orcad_sp" ] && [ ! -r "/proc/$orcad_sp/cmdline" ] && orcad_proc_own "$orcad_sp"; then printf "UNK\\n"; orcad_ps_hit=1; break; fi ;; (*"orcad.js"* | *"orcad-server.js"* | *"/orcad --"*) ' +
    'if [ -r "/proc/$orcad_sp/cmdline" ]; then ' +
    'if orcad_raw=$(tr "\\000" " " 2>/dev/null < "/proc/$orcad_sp/cmdline"); then ' +
    'if orcad_matches_args "$orcad_raw"; then orcad_pid_state "$orcad_sp"; case $? in (0) printf "PID:%s\\n" "$orcad_sp"; orcad_ps_hit=1; break;; (2) printf "EPERM\\n"; orcad_ps_hit=1; break;; esac; fi; ' +
    'elif [ -e "/proc/$orcad_sp" ] && orcad_proc_own "$orcad_sp"; then printf "UNK\\n"; orcad_ps_hit=1; break; fi; ' +
    'elif [ -e "/proc/$orcad_sp" ] && [ -r /proc/self/cmdline ] && orcad_proc_own "$orcad_sp"; then printf "UNK\\n"; orcad_ps_hit=1; break; fi;; esac; done; [ "$orcad_ps_hit" = 0 ] && printf "NONE\\n"; }); ' +
    'case "$orcad_ps_res" in PID:*) orcad_live_pid=${orcad_ps_res#PID:}; return 0;; NONE) return 1;; EPERM) return 3;; *) return 2;; esac; fi; '
  const viaProc =
    '[ -r /proc/self/cmdline ] || return 2; ' +
    'orcad_unreadable=0; ' +
    'for orcad_sp in /proc/[0-9]*; do orcad_sp=${orcad_sp#/proc/}; ' +
    '{ [ "$orcad_sp" = "$$" ] || [ "$orcad_sp" = "$PPID" ]; } && continue; ' +
    'orcad_sa=$(tr "\\000" " " 2>/dev/null < "/proc/$orcad_sp/cmdline") || orcad_sa=$(tr "\\000" " " 2>/dev/null < "/proc/$orcad_sp/cmdline") || { orcad_proc_own "$orcad_sp" && orcad_unreadable=1; continue; }; ' +
    'if orcad_matches_args "$orcad_sa"; then orcad_pid_state "$orcad_sp"; case $? in 0) orcad_live_pid=$orcad_sp; return 0;; 2) return 3;; esac; fi; done; ' +
    '[ "$orcad_unreadable" = 1 ] && return 2; return 1;'
  return `${procOwnFn}orcad_slot_live_pid() { orcad_live_pid=; if [ -r /proc/self/cmdline ]; then orcad_suid=$(stat -c %u "$orcad_ldir" 2>/dev/null || id -u 2>/dev/null); orcad_puid_pid=$(stat -c %u "$orcad_pid" 2>/dev/null); fi; ${viaPs}${viaProc} };`
}

/** Assigns `orcad_lboot` (boot + PID-namespace identity) and `orcad_pns` (Linux PID-ns inode) consistently across mutex holders. */
export function posixLaunchBootIdentityAssignment(host: RemoteHostPlatform): string {
  const pidNs =
    host.os === 'darwin'
      ? 'orcad_pns=;'
      : 'orcad_pns=$(readlink /proc/self/ns/pid 2>/dev/null); orcad_pns=${orcad_pns#*:}; ' +
        'if [ -z "$orcad_lboot" ] && [ -n "$kernel_boot_id" ] && [ -n "$orcad_pns" ]; then orcad_lboot="linux:$kernel_boot_id:/$orcad_pns"; ' +
        'elif [ -n "$orcad_lboot" ] && [ -n "$orcad_pns" ]; then case "$orcad_lboot" in *:*:*) orcad_lboot="$orcad_lboot/$orcad_pns" ;; *:*) orcad_lboot="$orcad_lboot:$orcad_pns" ;; esac; fi;'
  return `${posixCurrentBootIdentityAssignment(host, 'orcad_lboot')} ${pidNs}`
}

/** Assigns validated persistent `orcad_lmid` matching `profileStateAccessMachineIdentity()` (rejecting all-zero placeholders). */
export function posixMachineIdAssignment(host: RemoteHostPlatform): string {
  return host.os === 'darwin'
    ? 'orcad_lmid=$(ioreg -rd1 -c IOPlatformExpertDevice 2>/dev/null | sed -n \'s/.*"IOPlatformUUID" = "\\([^"]*\\)".*/\\1/p\' | head -n 1 | tr "A-Z" "a-z"); case "$orcad_lmid" in *[!0-9a-f-]* | 00000000-0000-0000-0000-000000000000) orcad_lmid= ;; ????????-????-????-????-????????????) ;; *) orcad_lmid= ;; esac;'
    : 'orcad_lmid=$(cat /etc/machine-id 2>/dev/null || cat /var/lib/dbus/machine-id 2>/dev/null || :); orcad_lmid=$(printf "%s" "$orcad_lmid" | tr "A-Z" "a-z"); case "$orcad_lmid" in *[!0-9a-f]* | 00000000000000000000000000000000) orcad_lmid= ;; ????????????????????????????????) ;; *) orcad_lmid= ;; esac;'
}

/** Per-slot mutex + live-incumbent guard so duplicate/concurrent launches never clobber live markers (#59592). */
export function posixSlotLaunchGuardCommands(args: {
  host: RemoteHostPlatform
  lockPath: string
  pidFile: string
  readinessFile: string
  slotBootTag: string
  crossNsProbe: string
  launcher: string
  server: string
  standalone: string
  legacyNodePath?: string
}): string[] {
  const machineIdAssignment = posixMachineIdAssignment(args.host)
  const dataRootOwnedCheck =
    // Prove userDataDir belongs to this host/launch before treating REFUSED or CLEAN probes as exit evidence.
    'orcad_data_root_owned=0; if [ "$orcad_is_local_fs" = 1 ] || [ "$orcad_same_machine" = 1 ]; then ' +
    'if [ -n "$orcad_pb" ]; then [ "$(cat "$orcad_data_boot" 2>/dev/null)" = "$orcad_pb" ] && orcad_data_root_owned=1; ' +
    'elif [ "$orcad_is_local_fs" = 1 ]; then orcad_pm_bid=$(head -n 1 "$orcad_pm_file" 2>/dev/null); orcad_cur_bid=$(cat /proc/sys/kernel/random/boot_id 2>/dev/null); ' +
    '[ -n "$orcad_pm_bid" ] && [ "$orcad_pm_bid" = "$orcad_cur_bid" ] && orcad_legacy_data_owned && orcad_data_root_owned=1; fi; fi;'
  const bootTimeAssignment =
    args.host.os === 'darwin'
      ? 'orcad_bt=${orcad_lboot#darwin:};'
      : 'orcad_bt=$(while read -r orcad_k orcad_v _; do [ "$orcad_k" = "btime" ] && { printf "%s" "$orcad_v"; break; }; done < /proc/stat 2>/dev/null);'
  const localPathCheckFn =
    args.host.os === 'darwin'
      ? 'orcad_path_is_local() { [ "$(df -l "$1" 2>/dev/null | wc -l)" -ge 2 ]; };'
      : 'orcad_path_is_local() { ' +
        'orcad_mp=$(stat -c %m "$1" 2>/dev/null); ' +
        'case "$orcad_mp" in /*) ;; *) orcad_mp=$(df -P "$1" 2>/dev/null | { read -r _; read -r _ _ _ _ _ orcad_m && printf "%s" "$orcad_m"; }) ;; esac; ' +
        'case "$orcad_mp" in *" "* | *"\\\\"*) orcad_mp_esc=$(printf "%s" "$orcad_mp" | sed \'s/\\\\/\\\\134/g; s/ /\\\\040/g\') ;; *) orcad_mp_esc=$orcad_mp ;; esac; ' +
        'orcad_fstype=; orcad_fsrc=; ' +
        'if [ -n "$orcad_mp_esc" ] && [ -r /proc/self/mountinfo ]; then ' +
        'while read -r _ _ _ _ orcad_m5 orcad_mrest; do ' +
        'if [ "$orcad_m5" = "$orcad_mp_esc" ]; then orcad_mafter=${orcad_mrest#*" - "}; ' +
        'if [ "$orcad_mafter" != "$orcad_mrest" ]; then orcad_fstype=${orcad_mafter%% *}; orcad_fsrc=${orcad_mafter#* }; orcad_fsrc=${orcad_fsrc%% *}; fi; fi; ' +
        'done < /proc/self/mountinfo; fi; ' +
        'case "$orcad_fsrc" in //*) orcad_fstype= ;; /dev/*) ;; *:*) orcad_fstype= ;; esac; ' +
        'case "$orcad_fstype" in ' +
        'ext2 | ext3 | ext4 | xfs | btrfs | zfs | f2fs | jfs | reiserfs | bcachefs | tmpfs | ramfs | overlay | overlayfs | ecryptfs | vfat | exfat | ntfs | ntfs3 | apfs | hfsplus | ufs | nilfs2 | erofs | squashfs) return 0 ;; ' +
        'fuseblk) case "$orcad_fsrc" in /dev/*) return 0 ;; esac ;; esac; return 1; };'
  const devFlag = args.host.os === 'darwin' ? '-f %d' : '-c %d'
  const fileMtimeExpr = (varName: string): string =>
    args.host.os === 'darwin'
      ? `stat -f %m "$${varName}" 2>/dev/null`
      : `stat -c %Y "$${varName}" 2>/dev/null`
  const flockAcquire =
    args.host.os === 'darwin'
      ? ''
      : 'if orcad_path_is_local "$orcad_sd" && command -v flock >/dev/null 2>&1 && { command exec 9>>"$orcad_llock.flk"; } 2>/dev/null; then while :; do orcad_fe=$(LC_ALL=C flock -x -n 9 2>&1); orcad_fr=$?; if [ "$orcad_fr" -eq 0 ]; then orcad_flk=flock; break; elif [ "$orcad_fr" -eq 1 ] && [ -z "$orcad_fe" ]; then [ "$(date +%s)" -ge "$orcad_lend" ] && orcad_guard_abort M1; orcad_wstep; else exec 9>&-; break; fi; done; fi; '
  const localRebootCheck =
    `orcad_pm_mt=$(${fileMtimeExpr('orcad_need_reboot_check')}); ` +
    'orcad_is_local_fs=0; orcad_path_is_local "$orcad_need_reboot_check" && orcad_is_local_fs=1; ' +
    'orcad_same_machine=0; [ -n "$orcad_lmid" ] && [ "$orcad_pb_mid" = "$orcad_lmid" ] && orcad_same_machine=1; ' +
    'if [ "$orcad_is_local_fs" = 1 ]; then ' +
    'case "$orcad_pm_mt:$orcad_bt" in [0-9]*:[0-9]*) [ "$orcad_pm_mt" -lt "$orcad_bt" ] && orcad_local_reboot=1 ;; esac; fi; ' +
    'if [ "$orcad_local_reboot" = 0 ]; then ' +
    `${dataRootOwnedCheck} orcad_ns_probe=$(orcad_ns_probe_fn); ` +
    `case "$orcad_ns_probe" in ${posixRelaunchProbeVerdictCases(args.host, fileMtimeExpr)} esac; fi;`
  const inData = (name: string): string => `"$orcad_ud/${name}"`
  return [
    `orcad_llock=${args.lockPath}; orcad_rfile=${args.readinessFile}; orcad_data_boot=${inData(`.orcad-launch-boot-${args.slotBootTag}`)}; orcad_devices_file=${inData(DEVICE_REGISTRY_FILENAME)};`,
    `orcad_host_inst_file=${inData(HOST_INSTALLATION_FILENAME)}; orcad_keypair_file=${inData(E2EE_KEYPAIR_FILENAME)}; orcad_meta_file=${inData(PRIMARY_RUNTIME_METADATA_FILE)}; orcad_inst_lock=${inData(ORCAD_LOCK_FILE_NAME)};`,
    // Define once so WSL direct-exec commands stay well under MAX_COMMAND_LINE_CHARS.
    // The answer is the probe's last non-empty line (a runtime may warn on stdout first); only a known answer is echoed.
    `orcad_ns_probe_fn() { orcad_npo=$( { ${args.crossNsProbe}; } | sed -n '/[^[:space:]]/h; \${x;p;}'); case "$orcad_npo" in ${ORCAD_PROBE_ANSWERS}) echo "$orcad_npo" ;; *) echo OTHER ;; esac; }; orcad_login_umask=$(umask); umask 077; ` +
      `orcad_rfile_ready() { [ -s "$orcad_rfile" ] || return 1; [ "$(head -c ${ORCAD_READINESS_MAX_BYTES + 1} "$orcad_rfile" 2>/dev/null | wc -c)" -le ${ORCAD_READINESS_MAX_BYTES} ] || return 2; head -c ${ORCAD_READINESS_MAX_BYTES} "$orcad_rfile" 2>/dev/null | grep -q '"orca_server_ready"'; };`,
    'orcad_jstr() { sed -n \'s/.*"\'"$1"\'"[[:space:]]*:[[:space:]]*"\\([^"]*\\)".*/\\1/p\' ${2:+"$2"} 2>/dev/null | head -n 1; }; ' +
      'orcad_legacy_data_owned() { ' +
      'orcad_rfile_ready || return 1; ' +
      `orcad_rdev=$(head -c ${ORCAD_READINESS_MAX_BYTES} "$orcad_rfile" 2>/dev/null | orcad_jstr deviceId); ` +
      '[ -n "$orcad_rdev" ] && grep -qF "\\"$orcad_rdev\\"" "$orcad_devices_file" 2>/dev/null && return 0; ' +
      `orcad_rcode=$(head -c ${ORCAD_READINESS_MAX_BYTES} "$orcad_rfile" 2>/dev/null | sed -n 's/.*"url"[[:space:]]*:[[:space:]]*"orca:\\/\\/pair?code=\\([^"&]*\\)".*/\\1/p' | head -n 1); ` +
      'if [ -n "$orcad_rcode" ]; then ' +
      'case $(( ${#orcad_rcode} % 4 )) in 2) orcad_rcode="$orcad_rcode==" ;; 3) orcad_rcode="$orcad_rcode=" ;; esac; ' +
      'orcad_rdec=$(printf "%s" "$orcad_rcode" | tr "_-" "/+" | { base64 -d 2>/dev/null || base64 -D 2>/dev/null; }); ' +
      'orcad_inst=$(orcad_jstr installationId "$orcad_host_inst_file"); [ -n "$orcad_inst" ] && case "$orcad_rdec" in *"\\"$orcad_inst\\""*) return 0 ;; esac; ' +
      'orcad_pk=$(orcad_jstr publicKeyB64 "$orcad_keypair_file"); [ -n "$orcad_pk" ] && case "$orcad_rdec" in *"\\"$orcad_pk\\""*) return 0 ;; esac; fi; ' +
      '{ [ -n "$orcad_rdev" ] || [ -n "$orcad_rcode" ]; } && return 1; ' +
      `if [ -e "$orcad_meta_file" ]; then orcad_rrt=$(head -c ${ORCAD_READINESS_MAX_BYTES} "$orcad_rfile" 2>/dev/null | orcad_jstr runtimeId); [ -n "$orcad_rrt" ] && grep -qF "\\"$orcad_rrt\\"" "$orcad_meta_file" 2>/dev/null; return $?; fi; ` +
      // Cleanly stopped legacy slot with pairing.available:false: boundEndpoint was already probed non-Orca/refused; require same local mount as slot.
      `${args.host.os === 'darwin' ? '' : '[ -n "$orcad_pm" ] && '}{ [ -z "$orcad_need_reboot_check" ] || [ "$orcad_need_reboot_check" = "$orcad_pm_file" ]; } && head -c ${ORCAD_READINESS_MAX_BYTES} "$orcad_rfile" 2>/dev/null | grep -q '"boundEndpoint"[[:space:]]*:[[:space:]]*"ws://' && orcad_path_is_local "$orcad_sd" && orcad_path_is_local "$orcad_ud" && orcad_sdev=$(stat ${devFlag} "$orcad_sd" 2>/dev/null) && orcad_udev=$(stat ${devFlag} "$orcad_ud" 2>/dev/null) && [ -n "$orcad_sdev" ] && [ "$orcad_sdev" = "$orcad_udev" ]; };`,
    // Require kernel reboot or verified same-PID-namespace identity before treating orcad.lock as dead on Linux.
    ...posixEndedPidNamespaceShellFunction(args.host),
    `orcad_inst_lock_dead() { ` +
      'orcad_lk_mid=$(orcad_jstr machineIdentity "$orcad_inst_lock"); ' +
      '{ [ -z "$orcad_lk_mid" ] || { [ -n "$orcad_lmid" ] && [ "$orcad_lk_mid" = "$orcad_lmid" ]; }; } || return 1; ' +
      `orcad_lkm=$(${fileMtimeExpr('orcad_inst_lock')}); ` +
      'case "$orcad_lkm:$orcad_bt" in [0-9]*:[0-9]*) [ "$orcad_lkm" -lt "$orcad_bt" ] && return 0 ;; esac; ' +
      `${
        args.host.os === 'darwin'
          ? 'orcad_lk_pid=$(sed -n \'s/.*"pid"[[:space:]]*:[[:space:]]*\\([1-9][0-9]*\\).*/\\1/p\' "$orcad_inst_lock" 2>/dev/null | head -n 1); case "$orcad_lk_pid" in "" | 0* | *[!0-9]* | ??????????*) return 1 ;; esac; orcad_pid_state "$orcad_lk_pid"; [ $? -eq 1 ]; };'
          : 'orcad_lk_bid=$(orcad_jstr bootId "$orcad_inst_lock"); orcad_cur_bid=$(cat /proc/sys/kernel/random/boot_id 2>/dev/null); [ -n "$orcad_lk_bid" ] && [ -n "$orcad_cur_bid" ] && [ "$orcad_lk_bid" != "$orcad_cur_bid" ] && return 0; ' +
            'orcad_lk_pns=$(orcad_jstr linuxPidNs "$orcad_inst_lock"); if [ -n "$orcad_lk_pns" ]; then [ -n "$orcad_pns" ] || return 1; if [ "$orcad_lk_pns" != "$orcad_pns" ]; then [ -n "$orcad_lk_bid" ] && [ "$orcad_lk_bid" = "$orcad_cur_bid" ] && [ -n "$orcad_lk_mid" ] && [ -n "$orcad_lmid" ] && orcad_pns_ended "$orcad_lk_pns"; return $?; fi; else orcad_lk_host=$(orcad_jstr host "$orcad_inst_lock"); { [ -z "$orcad_lk_host" ] || [ "$orcad_lk_host" = "$orcad_lnode" ]; } || return 1; case "$orcad_lkm" in [0-9]*) [ "$(($(date +%s) - orcad_lkm))" -ge 300 ] || return 1 ;; *) return 1 ;; esac; fi; ' +
            'orcad_lk_pid=$(sed -n \'s/.*"pid"[[:space:]]*:[[:space:]]*\\([1-9][0-9]*\\).*/\\1/p\' "$orcad_inst_lock" 2>/dev/null | head -n 1); case "$orcad_lk_pid" in "" | 0* | *[!0-9]* | ??????????*) return 1 ;; esac; ' +
            'orcad_lk_st=$(orcad_jstr linuxStartTicks "$orcad_inst_lock"); case "$orcad_lk_st" in *[!0-9]*) orcad_lk_st= ;; esac; orcad_pid_state "$orcad_lk_pid"; orcad_lks=$?; [ "$orcad_lks" -eq 1 ] && return 0; [ "$orcad_lks" -eq 0 ] && [ -n "$orcad_lk_st" ] && { orcad_lk_cs=$(orcad_pstart "$orcad_lk_pid" 2>/dev/null); [ -n "$orcad_lk_cs" ] && [ "$orcad_lk_cs" != "$orcad_lk_st" ]; }; };'
      }`,
    posixProcessAliveShellFunction(),
    // 0 live same-UID, 1 proven absent/zombie, 2 EPERM/unverifiable (foreign UID).
    `orcad_pid_state() { orcad_pe=$(LC_ALL=C kill -0 "$1" 2>&1) || { case "$orcad_pe" in ${POSIX_NO_SUCH_PROCESS_CASE}) return 1;; *) return 2;; esac; }; ` +
      'orcad_st=$(ps -o stat= -p "$1" 2>/dev/null) && [ -n "$orcad_st" ] || orcad_st=$(cat "/proc/$1/stat" 2>/dev/null) && orcad_st=${orcad_st##*") "}; ' +
      'case "$orcad_st" in Z*) return 1;; esac; return 0; };',
    posixProcessArgsShellFunction(),
    `orcad_launcher=${args.launcher}; orcad_server=${args.server}; orcad_standalone=${args.standalone};${args.legacyNodePath !== undefined ? ` orcad_legacy_rt=${quotePosixShell(args.legacyNodePath)};` : ''}`,
    posixSlotServerArgsMatchShellFunction(),
    'orcad_matches_slot() { { [ "$1" = "$$" ] || [ "$1" = "$PPID" ]; } && return 1; ' +
      'orcad_ma=$(orcad_args "$1") || return 1; orcad_matches_args "$orcad_ma"; };',
    posixSlotLivePidShellFunction(),
    // Single universal POSIX mutex (mkdir + host/boot/PID-scoped owner file + start-time identity + rmdir; no unmatched globs for zsh NOMATCH).
    'orcad_lock_claim() { orcad_oc=$(ls -1 "$1" 2>/dev/null | grep -c "^owner\\."); [ "${orcad_oc:-0}" -eq 1 ] && [ -e "$1/$orcad_ofile" ]; }; ' +
      'orcad_pstart() { if orcad_ps=$(cat "/proc/$1/stat" 2>/dev/null); then printf "%s\\n" "${orcad_ps##*") "}" | { read -r _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ orcad_p20 _ && printf "%s" "$orcad_p20"; }; else TZ=UTC LC_ALL=C ps -o lstart= -p "$1" 2>/dev/null; fi; }; ' +
      `orcad_guard_abort() { printf "%s\\n%s=%s\\n" ${ORCAD_LAUNCH_BLOCKED_MARKER} ${ORCAD_LAUNCH_BLOCKED_REASON_KEY} "$1"; exit 1; }; orcad_owner_here() { [ -n "$orcad_lboot" ] && { [ "$1" = "$orcad_lboot" ] || { [ -n "$orcad_pns" ] && [ "\${1%:*}" = "\${orcad_lboot%:*}" ] && [ "\${1#*/}" = "$orcad_pns" ]; }; }; }; orcad_fin_boot() { [ -n "$orcad_lboot" ] && [ "$orcad_flk" = flock ] || return 0; orcad_pbt="$orcad_pid-boot.tmp.$$"; printf "%s\\n%s\\n" "$orcad_lboot" "$orcad_lmid" > "$orcad_pbt" 2>/dev/null && command mv -f "$orcad_pbt" "$orcad_pid-boot" 2>/dev/null || { rm -f "$orcad_pbt" 2>/dev/null; return 1; }; }; ` +
      'orcad_wstep() { sleep 0.05 2>/dev/null || sleep 1; }; ' +
      `${posixLaunchBootIdentityAssignment(args.host)} ${bootTimeAssignment} ${machineIdAssignment} ${localPathCheckFn} ` +
      'orcad_lnode=$(uname -n 2>/dev/null || :); orcad_lid=${orcad_lmid:-$orcad_lnode}; orcad_self_start=$(orcad_pstart "$$" 2>/dev/null || :); ' +
      'orcad_otag=$(printf "%s" "${orcad_lid:-local}_${orcad_lboot:-noboot}" | tr -c "A-Za-z0-9_-" "_"); orcad_ofile="owner.${orcad_otag}.$$"; ' +
      'orcad_ldir="$orcad_llock.d"; orcad_ltmp="$orcad_llock.tmp.${orcad_otag}.$$"; orcad_ticket=; orcad_spid=; orcad_dbt=; orcad_pbt=; orcad_dbb=; orcad_lheld=0; orcad_flk=; ' +
      'trap \'rm -f "$orcad_ltmp" ${orcad_dbt:+"$orcad_dbt"} ${orcad_pbt:+"$orcad_pbt"} ${orcad_dbb:+"$orcad_dbb"} ${orcad_ticket:+"$orcad_ticket"} ${orcad_spid:+"$orcad_spid" "$orcad_spid.tmp"} 2>/dev/null; if [ "$orcad_lheld" = 1 ]; then rm -f "$orcad_ldir/$orcad_ofile" 2>/dev/null; rmdir "$orcad_ldir" 2>/dev/null; fi; exec 9>&- 2>/dev/null\' EXIT; ' +
      "trap 'exit 129' HUP; trap 'exit 130' INT; trap 'exit 143' TERM; " +
      `orcad_lend=$(($(date +%s) + 11)); ${flockAcquire}` +
      'orcad_lempty=0; while :; do ' +
      'if mkdir "$orcad_ldir" 2>/dev/null; then ' +
      'if printf "%s\\n%s\\n%s\\n%s\\n" "$orcad_lboot" "$orcad_self_start" "$orcad_lid" "$orcad_flk" > "$orcad_ltmp" 2>/dev/null && { ln "$orcad_ltmp" "$orcad_ldir/$orcad_ofile" 2>/dev/null || { [ ! -e "$orcad_ldir/$orcad_ofile" ] && command mv "$orcad_ltmp" "$orcad_ldir/$orcad_ofile" 2>/dev/null; }; }; then ' +
      'rm -f "$orcad_ltmp" 2>/dev/null; ' +
      'if orcad_lock_claim "$orcad_ldir"; then orcad_lheld=1; break; fi; ' +
      'rm -f "$orcad_ldir/$orcad_ofile" 2>/dev/null; rmdir "$orcad_ldir" 2>/dev/null; ' +
      'else rm -f "$orcad_ltmp" 2>/dev/null; rmdir "$orcad_ldir" 2>/dev/null; fi; ' +
      'else orcad_seen=0; orcad_owners=$(ls -1 "$orcad_ldir" 2>/dev/null | grep "^owner\\."); ' +
      'if [ -n "$orcad_owners" ]; then orcad_seen=1; orcad_lempty=0; ' +
      'printf "%s\\n" "$orcad_owners" | while IFS= read -r orcad_on; do orcad_of="$orcad_ldir/$orcad_on"; [ -e "$orcad_of" ] || continue; ' +
      'orcad_lp=${orcad_on##*.}; ' +
      'orcad_oh=$(head -n 1 "$orcad_of" 2>/dev/null); orcad_os=$(sed -n "2p" "$orcad_of" 2>/dev/null); orcad_omid=$(sed -n "3p" "$orcad_of" 2>/dev/null); orcad_oflk=$(sed -n "4p" "$orcad_of" 2>/dev/null); ' +
      'case "$orcad_lp" in "" | 0* | *[!0-9]* | ??????????* ) ;; * ) ' +
      'orcad_reclaim=0; ' +
      'if { orcad_owner_here "$orcad_oh" && { { [ -n "$orcad_lid" ] && [ "$orcad_omid" = "$orcad_lid" ]; } || { [ -z "$orcad_lmid" ] && orcad_path_is_local "$orcad_of"; }; }; } || { [ -z "$orcad_lboot" ] && [ -z "$orcad_oh" ] && orcad_path_is_local "$orcad_of"; }; then ' +
      'orcad_pid_state "$orcad_lp"; orcad_lps=$?; ' +
      'if [ "$orcad_lps" -eq 1 ]; then orcad_reclaim=1; ' +
      'elif [ "$orcad_lps" -eq 0 ] && [ -n "$orcad_os" ]; then orcad_cs=$(orcad_pstart "$orcad_lp" 2>/dev/null); [ -n "$orcad_cs" ] && [ "$orcad_cs" != "$orcad_os" ] && orcad_reclaim=1; fi; ' +
      // Kernel flock spans Linux PID namespaces: holding FD 9 proves a same-kernel local flock owner exited.
      // Without flock on both sides, a same-kernel owner from an ended WSL PID namespace is still provably gone; otherwise require reboot.
      `else if [ "$orcad_flk" = flock ] && [ "$orcad_oflk" = flock ] && [ -n "$orcad_lboot" ] && [ "\${orcad_oh%:*}" = "\${orcad_lboot%:*}" ] && orcad_path_is_local "$orcad_of"; then orcad_reclaim=1; ${args.host.os === 'darwin' ? '' : 'elif orcad_owner_ns_ended "$orcad_of" "$orcad_oh" "$orcad_omid"; then orcad_reclaim=1; '}` +
      `else orcad_om=$(${fileMtimeExpr('orcad_of')}); ` +
      'case "$orcad_om:$orcad_bt" in [0-9]*:[0-9]*) [ "$orcad_om" -lt "$orcad_bt" ] && orcad_path_is_local "$orcad_of" && orcad_reclaim=1 ;; esac; fi; fi; ' +
      'if [ "$orcad_reclaim" = 1 ]; then rm -f "$orcad_of" 2>/dev/null; rmdir "$orcad_ldir" 2>/dev/null; fi;; esac; done; fi; ' +
      'if [ "$orcad_seen" = 0 ] && [ -d "$orcad_ldir" ]; then ' +
      'orcad_lempty=$((orcad_lempty + 1)); [ "$orcad_lempty" -ge 5 ] && { rmdir "$orcad_ldir" 2>/dev/null; orcad_lempty=0; }; fi; fi; ' +
      '[ "$(date +%s)" -ge "$orcad_lend" ] && orcad_guard_abort M2; ' +
      'orcad_wstep; done;',
    // Never replace markers from another host or isolated PID namespace; verify boot+PID-ns identity independently of hostname.
    `orcad_pm_file="$orcad_pid${ORCAD_PID_MACHINE_FILENAME.slice(ORCAD_PID_FILENAME.length)}";`,
    'orcad_pm_boot_file="$orcad_pid-boot";',
    'orcad_pb=$(head -n 1 "$orcad_pm_boot_file" 2>/dev/null); orcad_pb_mid=$(sed -n "2p" "$orcad_pm_boot_file" 2>/dev/null); orcad_pb_st=$(sed -n "3p" "$orcad_pm_boot_file" 2>/dev/null); orcad_pm=$(cat "$orcad_pm_file" 2>/dev/null); ' +
      'orcad_need_reboot_check=; ' +
      'if [ -n "$orcad_pb" ]; then ' +
      'orcad_same_boot=0; ' +
      'if [ -n "$orcad_lboot" ] && { [ "$orcad_pb" = "$orcad_lboot" ] || { [ -n "$orcad_pns" ] && case "$orcad_pb" in */*) [ "${orcad_pb%:*}" = "${orcad_lboot%:*}" ] && [ "${orcad_pb##*/}" = "$orcad_pns" ] ;; *) false ;; esac; }; }; then orcad_same_boot=1; fi; ' +
      'if [ "$orcad_same_boot" != 1 ] || { [ -n "$orcad_pb_mid" ] && [ -n "$orcad_lmid" ] && [ "$orcad_pb_mid" != "$orcad_lmid" ]; }; then orcad_need_reboot_check=$orcad_pm_boot_file; fi; ' +
      `elif [ -n "$orcad_pm" ]; then orcad_here=$(${ORCAD_LAUNCH_MACHINE_COMMAND} 2>/dev/null); ` +
      '[ "$orcad_pm" != "$orcad_here" ] && orcad_need_reboot_check=$orcad_pm_file; fi; ' +
      'if [ -n "$orcad_need_reboot_check" ]; then ' +
      `orcad_local_reboot=0; ${localRebootCheck} ` +
      '[ "$orcad_local_reboot" = 1 ] || orcad_guard_abort "F:$orcad_ns_probe:$orcad_is_local_fs$orcad_data_root_owned"; fi;',
    `orcad_cur_pid=$(cat ${args.pidFile} 2>/dev/null);`,
    'case "$orcad_cur_pid" in "" | 0* | *[!0-9]* | ??????????* ) ;; ' +
      '* ) if [ "$orcad_cur_pid" != "$$" ] && [ "$orcad_cur_pid" != "$PPID" ]; then ' +
      'orcad_pid_state "$orcad_cur_pid"; orcad_cps=$?; ' +
      'if [ "$orcad_cps" -eq 0 ]; then ' +
      'if orcad_cur_ma=$(orcad_args "$orcad_cur_pid"); then ' +
      `if orcad_matches_args "$orcad_cur_ma"; then printf "%s\\n%s\\n" ${ORCAD_LAUNCH_REUSED_MARKER} "$orcad_cur_pid"; exit 0; fi; ` +
      'elif orcad_alive "$orcad_cur_pid"; then orcad_guard_abort P1; fi; ' +
      'elif [ "$orcad_cps" -eq 2 ]; then ' +
      'if ! orcad_cur_ma=$(orcad_args "$orcad_cur_pid") || orcad_matches_args "$orcad_cur_ma"; then orcad_guard_abort P2; fi; fi; fi;; esac;',
    'orcad_slot_live_pid; orcad_scan_st=$?;',
    // Defer .orcad-pid repair until the caller validates runtime metadata ownership so stale readiness is never promoted to LIVE.
    `if [ "$orcad_scan_st" -eq 0 ] && [ -n "$orcad_live_pid" ]; then printf "%s\\n%s\\n" ${ORCAD_LAUNCH_REUSED_MARKER} "$orcad_live_pid"; exit 0; fi;`,
    'case "$orcad_scan_st" in 2) orcad_guard_abort S1 ;; 3) orcad_guard_abort S2 ;; esac;',
    // Unmarked slots, legacy .orcad-pid-machine, or Linux hosts without PID-ns ID lack namespace identity; probe the data root before replacing markers.
    'if { [ -z "$orcad_pb" ] || { [ -r /proc/self/cmdline ] && [ -z "$orcad_pns" ]; }; } && [ -z "$orcad_need_reboot_check" ]; then ' +
      'orcad_leg_probe=$(orcad_ns_probe_fn); ' +
      'case "$orcad_leg_probe" in CLEAN | REFUSED | MISSING_SOCK) ' +
      'orcad_rfile_ready; case $? in 0) orcad_legacy_data_owned || orcad_guard_abort U1 ;; 2) orcad_guard_abort U2 ;; esac; ' +
      'if [ "$orcad_leg_probe" = REFUSED ]; then { orcad_path_is_local "$orcad_meta_file" && { [ ! -e "$orcad_inst_lock" ] || { orcad_path_is_local "$orcad_inst_lock" && orcad_inst_lock_dead; }; }; } || orcad_guard_abort U:REFUSED; fi; ' +
      'if [ "$orcad_leg_probe" = MISSING_SOCK ]; then { [ -e "$orcad_inst_lock" ] && orcad_path_is_local "$orcad_inst_lock" && orcad_inst_lock_dead; } || orcad_guard_abort U:MISSING_SOCK; fi ;; ' +
      'BAD_META) orcad_rfile_ready; case $? in 0) orcad_legacy_data_owned || orcad_guard_abort U1 ;; 2) orcad_guard_abort U2 ;; esac; orcad_leg_ok=0; ' +
      `if [ -e "$orcad_inst_lock" ]; then if orcad_path_is_local "$orcad_inst_lock"; then orcad_lkm=$(${fileMtimeExpr('orcad_inst_lock')}); case "$orcad_lkm" in [0-9]*) [ "$(($(date +%s) - orcad_lkm))" -gt 30 ] && orcad_inst_lock_dead && orcad_leg_ok=1 ;; esac; fi; ` +
      `elif [ -e "$orcad_meta_file" ] && orcad_path_is_local "$orcad_meta_file"; then orcad_mm=$(${fileMtimeExpr('orcad_meta_file')}); case "$orcad_mm:$orcad_bt" in [0-9]*:[0-9]*) [ "$orcad_mm" -lt "$orcad_bt" ] && orcad_leg_ok=1 ;; esac; fi; [ "$orcad_leg_ok" = 1 ] || orcad_guard_abort U:BAD_META ;; ` +
      '*) orcad_guard_abort "U:$orcad_leg_probe" ;; esac; fi;'
  ]
}

/** Hold the launch lock until the launched PID has exec'd into the server (or exited); only abort proven hung wrappers. */
export function posixWaitForSlotExecCommand(pidExpr: string): string {
  return (
    'orcad_eend=$(($(date +%s) + 10)); ' +
    `while [ "$(date +%s)" -lt "$orcad_eend" ] && orcad_alive ${pidExpr} && ! orcad_matches_slot ${pidExpr}; do orcad_wstep; done; ` +
    `if orcad_matches_slot ${pidExpr}; then :; ` +
    `elif ! orcad_alive ${pidExpr}; then [ ! -e "$orcad_inst_lock" ] && [ ! -e "$orcad_meta_file" ] && [ ! -s "$orcad_rfile" ] && rm -f "$orcad_pid-boot" "$orcad_data_boot" 2>/dev/null || :; ` +
    `else orcad_ea=$(orcad_args ${pidExpr} 2>/dev/null); ` +
    'while :; do case "$orcad_ea" in " "* | "\t"*) orcad_ea=${orcad_ea#?} ;; *) break ;; esac; done; ' +
    'case "$orcad_ea" in sh\\ * | */sh\\ * | bash\\ * | */bash\\ * | dash\\ * | */dash\\ * | zsh\\ * | */zsh\\ * | ash\\ * | */ash\\ * | ksh\\ * | */ksh\\ *) ' +
    `case "$orcad_ea" in *"orcad_matches_slot()"* | *"orcad-launch"*) kill ${pidExpr} 2>/dev/null || :; rm -f "$orcad_pid" 2>/dev/null || :;; esac;; esac; ` +
    'exit 1; fi;'
  )
}
