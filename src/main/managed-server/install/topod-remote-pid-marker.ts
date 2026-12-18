import { TOPOD_BUN_RUNTIME_FILENAME } from '../../../shared/remote-runtime/topod-distribution/topod-artifacts'
import { PRIMARY_RUNTIME_METADATA_FILE } from '../../../shared/remote-runtime/bootstrap/runtime-bootstrap'
import { E2EE_KEYPAIR_FILENAME } from '../../../shared/remote-runtime/host-store/runtime-e2ee-keypair-file'
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import type { RemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'
import { TOPOD_LOCK_FILE_NAME } from '../../topod/instance-lock/topod-instance-lock'
import { HOST_INSTALLATION_FILENAME } from '../../runtime/hosts/platform-probe/host-descriptor'
import { DEVICE_REGISTRY_FILENAME } from '../../runtime/rpc/server/pairing/mobile-pairing-files'
import {
  TOPOD_LAUNCH_MACHINE_COMMAND,
  TOPOD_PID_FILENAME,
  TOPOD_PID_MACHINE_FILENAME,
  TOPOD_READINESS_MAX_BYTES,
  POSIX_NO_SUCH_PROCESS_CASE,
  posixProcessAliveShellFunction,
  posixProcessArgsShellFunction
} from './topod-remote-host-support'
import { posixCurrentBootIdentityAssignment } from './remote-install-lock-boot-identity'
import { posixEndedPidNamespaceShellFunction } from './topod-ended-pid-namespace-shell'

// A slot's PID marker can be empty or garbled after a crash; these shell pieces write it safely and judge it fail-closed (#51014).

/** Shell that records `value` at `path` via temp file and rename, so an interrupted write leaves no empty marker. */
export function writeTopodPidAtomicallyCommand(value: string, path: string): string {
  return `{ echo ${value} > "${path}.tmp.$$" && mv -f "${path}.tmp.$$" "${path}" || { rm -f "${path}.tmp.$$"; false; }; }`
}

/** Defines `topod_slot_busy L S [B]` (0 another process's argv names an entry, 1 none, 2 unprovable) and `topod_unnamed`. */
export function posixSlotProcessScanShellFunction(): string {
  // The glob expands before this shell forks a reader, so only $$ and $PPID can be the probe.
  // A listed process whose argv cannot be read may run the slot, so it is unprovable, not absent.
  const viaProc =
    'for topod_sp in /proc/[0-9]*; do topod_sp=${topod_sp#/proc/}; ' +
    '{ [ "$topod_sp" = "$$" ] || [ "$topod_sp" = "$PPID" ]; } && continue; ' +
    'topod_sa=$(tr "\\000" " " 2>/dev/null < "/proc/$topod_sp/cmdline") || ' +
    '{ [ -e "/proc/$topod_sp" ] && return 2; continue; }; ' +
    'case "$topod_sa" in *"$1"* | *"$2"*) return 0;; esac; ' +
    // Standalone Bun slots also run BUN_BE_BUN children (detached PTY daemon, CLI); match the server flag.
    'if [ -n "$3" ]; then case "$topod_sa" in *"$3 --json"*) return 0;; esac; fi; done; return 1;'
  // A subshell that has not exec'd ps yet carries this shell's argv, so skip this shell's children.
  // The match is printed, not exited on, so no shell's last-pipeline-stage semantics matter.
  const viaPs =
    'topod_sl=$(ps -A -ww -o pid= -o ppid= -o args= 2>/dev/null) && [ -n "$topod_sl" ] || return 2; ' +
    'topod_sm=$(printf "%s\\n" "$topod_sl" | while read -r topod_sp topod_spp topod_sa; do ' +
    '{ [ "$topod_sp" = "$$" ] || [ "$topod_sp" = "$PPID" ] || [ "$topod_spp" = "$$" ]; } && continue; ' +
    // The leading "(" keeps older bash parsers from closing $( at the pattern's ")".
    'case "$topod_sa" in (*"$1"* | *"$2"*) echo busy; break;; esac; ' +
    'if [ -n "$3" ]; then case "$topod_sa" in (*"$3 --json"*) echo busy; break;; esac; fi; done); ' +
    '[ -n "$topod_sm" ] && return 0; return 1;'
  return (
    `topod_slot_busy() { if [ -r /proc/self/cmdline ]; then ${viaProc} fi; ${viaPs} }; ` +
    // A marker naming no PID is stale only when no process runs this slot.
    'topod_unnamed() { topod_slot_busy "$topod_launcher" "$topod_server" "$topod_standalone"; ' +
    'case $? in 1) echo DEAD;; *) echo UNKNOWN;; esac; };'
  )
}

/** Marker line printed before the incumbent PID when a launch reuses an already-running slot process (#59592). */
export const TOPOD_LAUNCH_REUSED_MARKER = 'TOPOD_LAUNCH_REUSED'
/** Marker line printed before exiting nonzero when the launch guard aborts before spawning any process (#59592). */
export const TOPOD_LAUNCH_BLOCKED_MARKER = 'TOPOD_LAUNCH_BLOCKED'
/** Marker line printed immediately after this launch attempt spawns a candidate process (#59592). */
export const TOPOD_LAUNCH_SPAWNED_MARKER = 'TOPOD_LAUNCH_SPAWNED'

/** Defines `topod_matches_args ARGS` verifying strict server argv boundaries (never shells or probes mentioning the path). */
export function posixSlotServerArgsMatchShellFunction(): string {
  return (
    'topod_matches_args() { topod_s=$1; ' +
    'while :; do case "$topod_s" in " "* | "\t"*) topod_s=${topod_s#?} ;; *) break ;; esac; done; ' +
    '[ -n "$topod_s" ] || return 1; ' +
    'for topod_f in --json --bind --port; do ' +
    'case "$topod_s" in "$topod_standalone $topod_f" | "$topod_standalone $topod_f "*) return 0 ;; esac; done; ' +
    'topod_pre=; ' +
    'for topod_e in "$topod_launcher" "$topod_server"; do for topod_f in --json --bind --port; do ' +
    'case "$topod_s" in *" $topod_e $topod_f" | *" $topod_e $topod_f "*) topod_pre=${topod_s%%" $topod_e $topod_f"*}; break 2 ;; esac; done; done; ' +
    '[ -n "$topod_pre" ] || return 1; ' +
    // Strip trailing runtime --flags from the end so paths containing " -- " (e.g. "/home/dev -- work/.../node") stay intact.
    'topod_rt=$topod_pre; while :; do case "$topod_rt" in ' +
    '*" --"*) topod_tail=${topod_rt##*" "}; case "$topod_tail" in ' +
    '--*) case "$topod_tail" in */* | *\'"\'* | *"\'"* | *";"* | *"*"* | *"?"* | *"["*) break ;; ' +
    '*) topod_rt=${topod_rt%" $topod_tail"} ;; esac ;; *) break ;; esac ;; *) break ;; esac; done; ' +
    'case "$topod_rt" in "") return 1 ;; /*) [ -x "$topod_rt" ] || case "$topod_rt" in *\'"\'* | *";"* | *"|"* | *"&"* | *" -"* | *" /"*) return 1 ;; esac ;; *" "* | *"\t"*) return 1 ;; esac; ' +
    'if { [ -n "${topod_runtime:-}" ] && [ "$topod_rt" = "$topod_runtime" ]; } || { [ -n "${topod_legacy_rt:-}" ] && [ "$topod_rt" = "$topod_legacy_rt" ]; }; then return 0; fi; ' +
    `case "\${topod_rt##*/}" in node | node[0-9.]* | nodejs | bun | bun[0-9.]* | ${TOPOD_BUN_RUNTIME_FILENAME} | electron) return 0;; *) return 1;; esac; };`
  )
}

/** Defines `topod_slot_live_pid` (0 found in `topod_live_pid`, 1 confirmed none, 2 discovery unavailable/inconclusive/foreign-UID). */
export function posixSlotLivePidShellFunction(): string {
  // Under hidepid=1 or shared hosts only processes whose UID can own this slot (or unverifiable UID) make unreadable /proc cmdline inconclusive.
  const procOwnFn =
    'topod_proc_own() { topod_pid_state "$1"; [ $? -ne 1 ] || return 1; topod_puid=$(stat -c %u "/proc/$1" 2>/dev/null); ' +
    '[ -z "$topod_puid" ] || [ -z "$topod_suid" ] || [ "$topod_puid" = "$topod_suid" ] || { [ -n "$topod_puid_pid" ] && [ "$topod_puid" = "$topod_puid_pid" ]; }; }; '
  // Prefer one `ps` snapshot (O(1) spawns on busy hosts), falling back to raw /proc if `ps` truncates argv despite -ww, and checking raw /proc cmdline for Unicode paths (#65477).
  const viaPs =
    'topod_sl=$(ps -A -ww -o pid= -o ppid= -o args= 2>/dev/null) || topod_sl=; ' +
    'if [ -n "$topod_sl" ] && [ -r "/proc/$$/cmdline" ]; then topod_scl=$(tr "\\000" " " 2>/dev/null < "/proc/$$/cmdline"); topod_sps=$(ps -ww -o args= -p "$$" 2>/dev/null); [ "${#topod_sps}" -lt "$(( ${#topod_scl} - 4 ))" ] && topod_sl=; fi; ' +
    'if [ -n "$topod_sl" ]; then ' +
    'topod_ps_res=$(printf "%s\\n" "$topod_sl" | { topod_ps_hit=0; while read -r topod_sp topod_spp topod_sa; do ' +
    '{ [ "$topod_sp" = "$$" ] || [ "$topod_sp" = "$PPID" ] || [ "$topod_spp" = "$$" ]; } && continue; ' +
    'if topod_matches_args "$topod_sa"; then ' +
    'topod_pid_state "$topod_sp"; case $? in (0) printf "PID:%s\\n" "$topod_sp"; topod_ps_hit=1; break;; (2) printf "UNK\\n"; topod_ps_hit=1; break;; esac; fi; ' +
    'case "$topod_sa" in (\\[?*) if [ -e "/proc/$topod_sp" ] && [ ! -r "/proc/$topod_sp/cmdline" ] && topod_proc_own "$topod_sp"; then printf "UNK\\n"; topod_ps_hit=1; break; fi ;; (*"topod.js"* | *"topod-server.js"* | *"/topod --"*) ' +
    'if [ -r "/proc/$topod_sp/cmdline" ]; then ' +
    'if topod_raw=$(tr "\\000" " " 2>/dev/null < "/proc/$topod_sp/cmdline"); then ' +
    'if topod_matches_args "$topod_raw"; then topod_pid_state "$topod_sp"; case $? in (0) printf "PID:%s\\n" "$topod_sp"; topod_ps_hit=1; break;; (2) printf "UNK\\n"; topod_ps_hit=1; break;; esac; fi; ' +
    'elif [ -e "/proc/$topod_sp" ] && topod_proc_own "$topod_sp"; then printf "UNK\\n"; topod_ps_hit=1; break; fi; ' +
    'elif [ -e "/proc/$topod_sp" ] && [ -r /proc/self/cmdline ] && topod_proc_own "$topod_sp"; then printf "UNK\\n"; topod_ps_hit=1; break; fi;; esac; done; [ "$topod_ps_hit" = 0 ] && printf "NONE\\n"; }); ' +
    'case "$topod_ps_res" in PID:*) topod_live_pid=${topod_ps_res#PID:}; return 0;; NONE) return 1;; *) return 2;; esac; fi; '
  const viaProc =
    '[ -r /proc/self/cmdline ] || return 2; ' +
    'topod_unreadable=0; ' +
    'for topod_sp in /proc/[0-9]*; do topod_sp=${topod_sp#/proc/}; ' +
    '{ [ "$topod_sp" = "$$" ] || [ "$topod_sp" = "$PPID" ]; } && continue; ' +
    'topod_sa=$(tr "\\000" " " 2>/dev/null < "/proc/$topod_sp/cmdline") || topod_sa=$(tr "\\000" " " 2>/dev/null < "/proc/$topod_sp/cmdline") || { topod_proc_own "$topod_sp" && topod_unreadable=1; continue; }; ' +
    'if topod_matches_args "$topod_sa"; then topod_pid_state "$topod_sp"; case $? in 0) topod_live_pid=$topod_sp; return 0;; 2) return 2;; esac; fi; done; ' +
    '[ "$topod_unreadable" = 1 ] && return 2; return 1;'
  return `${procOwnFn}topod_slot_live_pid() { topod_live_pid=; if [ -r /proc/self/cmdline ]; then topod_suid=$(stat -c %u "$topod_ldir" 2>/dev/null || id -u 2>/dev/null); topod_puid_pid=$(stat -c %u "$topod_pid" 2>/dev/null); fi; ${viaPs}${viaProc} };`
}

/** Assigns `topod_lboot` (boot + PID-namespace identity) and `topod_pns` (Linux PID-ns inode) consistently across mutex holders. */
export function posixLaunchBootIdentityAssignment(host: RemoteHostPlatform): string {
  const pidNs =
    host.os === 'darwin'
      ? 'topod_pns=;'
      : 'topod_pns=$(readlink /proc/self/ns/pid 2>/dev/null); topod_pns=${topod_pns#*:}; ' +
        'if [ -z "$topod_lboot" ] && [ -n "$kernel_boot_id" ] && [ -n "$topod_pns" ]; then topod_lboot="linux:$kernel_boot_id:/$topod_pns"; ' +
        'elif [ -n "$topod_lboot" ] && [ -n "$topod_pns" ]; then case "$topod_lboot" in *:*:*) topod_lboot="$topod_lboot/$topod_pns" ;; *:*) topod_lboot="$topod_lboot:$topod_pns" ;; esac; fi;'
  return `${posixCurrentBootIdentityAssignment(host, 'topod_lboot')} ${pidNs}`
}

/** Assigns validated persistent `topod_lmid` matching `profileStateAccessMachineIdentity()` (rejecting all-zero placeholders). */
export function posixMachineIdAssignment(host: RemoteHostPlatform): string {
  return host.os === 'darwin'
    ? 'topod_lmid=$(ioreg -rd1 -c IOPlatformExpertDevice 2>/dev/null | sed -n \'s/.*"IOPlatformUUID" = "\\([^"]*\\)".*/\\1/p\' | head -n 1 | tr "A-Z" "a-z"); case "$topod_lmid" in *[!0-9a-f-]* | 00000000-0000-0000-0000-000000000000) topod_lmid= ;; ????????-????-????-????-????????????) ;; *) topod_lmid= ;; esac;'
    : 'topod_lmid=$(cat /etc/machine-id 2>/dev/null || cat /var/lib/dbus/machine-id 2>/dev/null || :); topod_lmid=$(printf "%s" "$topod_lmid" | tr "A-Z" "a-z"); case "$topod_lmid" in *[!0-9a-f]* | 00000000000000000000000000000000) topod_lmid= ;; ????????????????????????????????) ;; *) topod_lmid= ;; esac;'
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
    'topod_data_root_owned=0; if [ "$topod_is_local_fs" = 1 ] || [ "$topod_same_machine" = 1 ]; then ' +
    'if [ -n "$topod_pb" ]; then [ "$(cat "$topod_data_boot" 2>/dev/null)" = "$topod_pb" ] && topod_data_root_owned=1; ' +
    'elif [ "$topod_is_local_fs" = 1 ]; then topod_pm_bid=$(head -n 1 "$topod_pm_file" 2>/dev/null); topod_cur_bid=$(cat /proc/sys/kernel/random/boot_id 2>/dev/null); ' +
    '[ -n "$topod_pm_bid" ] && [ "$topod_pm_bid" = "$topod_cur_bid" ] && topod_legacy_data_owned && topod_data_root_owned=1; fi; fi;'
  const cleanRecoveryCase =
    'CLEAN) [ "$topod_data_root_owned" = 1 ] && { topod_rfile_ready || { [ "$topod_flk" = flock ] && [ "$topod_is_local_fs" = 1 ] && [ -n "$topod_lboot" ] && [ "${topod_pb%:*}" = "${topod_lboot%:*}" ] && { [ "$topod_pb_st" = pre:flock ] || case "$topod_pm_mt" in [0-9]*) [ "$(($(date +%s) - topod_pm_mt))" -ge 300 ] ;; *) false ;; esac; }; }; } && topod_local_reboot=1 ;;'
  const bootTimeAssignment =
    args.host.os === 'darwin'
      ? 'topod_bt=${topod_lboot#darwin:};'
      : 'topod_bt=$(while read -r topod_k topod_v _; do [ "$topod_k" = "btime" ] && { printf "%s" "$topod_v"; break; }; done < /proc/stat 2>/dev/null);'
  const localPathCheckFn =
    args.host.os === 'darwin'
      ? 'topod_path_is_local() { [ "$(df -l "$1" 2>/dev/null | wc -l)" -ge 2 ]; };'
      : 'topod_path_is_local() { ' +
        'topod_mp=$(stat -c %m "$1" 2>/dev/null); ' +
        'case "$topod_mp" in /*) ;; *) topod_mp=$(df -P "$1" 2>/dev/null | { read -r _; read -r _ _ _ _ _ topod_m && printf "%s" "$topod_m"; }) ;; esac; ' +
        'case "$topod_mp" in *" "* | *"\\\\"*) topod_mp_esc=$(printf "%s" "$topod_mp" | sed \'s/\\\\/\\\\134/g; s/ /\\\\040/g\') ;; *) topod_mp_esc=$topod_mp ;; esac; ' +
        'topod_fstype=; topod_fsrc=; ' +
        'if [ -n "$topod_mp_esc" ] && [ -r /proc/self/mountinfo ]; then ' +
        'while read -r _ _ _ _ topod_m5 topod_mrest; do ' +
        'if [ "$topod_m5" = "$topod_mp_esc" ]; then topod_mafter=${topod_mrest#*" - "}; ' +
        'if [ "$topod_mafter" != "$topod_mrest" ]; then topod_fstype=${topod_mafter%% *}; topod_fsrc=${topod_mafter#* }; topod_fsrc=${topod_fsrc%% *}; fi; fi; ' +
        'done < /proc/self/mountinfo; fi; ' +
        'case "$topod_fsrc" in //*) topod_fstype= ;; /dev/*) ;; *:*) topod_fstype= ;; esac; ' +
        'case "$topod_fstype" in ' +
        'ext2 | ext3 | ext4 | xfs | btrfs | zfs | f2fs | jfs | reiserfs | bcachefs | tmpfs | ramfs | overlay | overlayfs | ecryptfs | vfat | exfat | ntfs | ntfs3 | apfs | hfsplus | ufs | nilfs2 | erofs | squashfs) return 0 ;; ' +
        'fuseblk) case "$topod_fsrc" in /dev/*) return 0 ;; esac ;; esac; return 1; };'
  const devFlag = args.host.os === 'darwin' ? '-f %d' : '-c %d'
  const fileMtimeExpr = (varName: string): string =>
    args.host.os === 'darwin'
      ? `stat -f %m "$${varName}" 2>/dev/null`
      : `stat -c %Y "$${varName}" 2>/dev/null`
  const flockAcquire =
    args.host.os === 'darwin'
      ? ''
      : 'if topod_path_is_local "$topod_sd" && command -v flock >/dev/null 2>&1 && { command exec 9>>"$topod_llock.flk"; } 2>/dev/null; then while :; do topod_fe=$(LC_ALL=C flock -x -n 9 2>&1); topod_fr=$?; if [ "$topod_fr" -eq 0 ]; then topod_flk=flock; break; elif [ "$topod_fr" -eq 1 ] && [ -z "$topod_fe" ]; then [ "$(date +%s)" -ge "$topod_lend" ] && topod_guard_abort; sleep "$topod_wstep"; else exec 9>&-; break; fi; done; fi; '
  const localRebootCheck =
    `topod_pm_mt=$(${fileMtimeExpr('topod_need_reboot_check')}); ` +
    'topod_is_local_fs=0; topod_path_is_local "$topod_need_reboot_check" && topod_is_local_fs=1; ' +
    'topod_same_machine=0; [ -n "$topod_lmid" ] && [ "$topod_pb_mid" = "$topod_lmid" ] && topod_same_machine=1; ' +
    'if [ "$topod_is_local_fs" = 1 ]; then ' +
    'case "$topod_pm_mt:$topod_bt" in [0-9]*:[0-9]*) [ "$topod_pm_mt" -lt "$topod_bt" ] && topod_local_reboot=1 ;; esac; fi; ' +
    'if [ "$topod_local_reboot" = 0 ]; then ' +
    `${dataRootOwnedCheck} topod_ns_probe=$(topod_ns_probe_fn); ` +
    `case "$topod_ns_probe" in ${args.host.os === 'darwin' ? '' : 'REFUSED) [ "$topod_is_local_fs" = 1 ] && [ "$topod_data_root_owned" = 1 ] && { [ ! -e "$topod_inst_lock" ] || { topod_path_is_local "$topod_inst_lock" && topod_inst_lock_dead; }; } && topod_local_reboot=1 ;; '}${cleanRecoveryCase} esac; fi;`
  const inData = (name: string): string => `"$topod_ud/${name}"`
  return [
    `topod_llock=${args.lockPath}; topod_rfile=${args.readinessFile}; topod_data_boot=${inData(`.topod-launch-boot-${args.slotBootTag}`)}; topod_devices_file=${inData(DEVICE_REGISTRY_FILENAME)};`,
    `topod_host_inst_file=${inData(HOST_INSTALLATION_FILENAME)}; topod_keypair_file=${inData(E2EE_KEYPAIR_FILENAME)}; topod_meta_file=${inData(PRIMARY_RUNTIME_METADATA_FILE)}; topod_inst_lock=${inData(TOPOD_LOCK_FILE_NAME)};`,
    // Define once so WSL direct-exec commands stay well under MAX_COMMAND_LINE_CHARS.
    `topod_ns_probe_fn() { ${args.crossNsProbe}; }; topod_login_umask=$(umask); umask 077; ` +
      `topod_rfile_ready() { [ -s "$topod_rfile" ] || return 1; [ "$(head -c ${TOPOD_READINESS_MAX_BYTES + 1} "$topod_rfile" 2>/dev/null | wc -c)" -le ${TOPOD_READINESS_MAX_BYTES} ] || return 2; head -c ${TOPOD_READINESS_MAX_BYTES} "$topod_rfile" 2>/dev/null | grep -q '"topo_server_ready"'; };`,
    'topod_jstr() { sed -n \'s/.*"\'"$1"\'"[[:space:]]*:[[:space:]]*"\\([^"]*\\)".*/\\1/p\' ${2:+"$2"} 2>/dev/null | head -n 1; }; ' +
      'topod_legacy_data_owned() { ' +
      'topod_rfile_ready || return 1; ' +
      `topod_rdev=$(head -c ${TOPOD_READINESS_MAX_BYTES} "$topod_rfile" 2>/dev/null | topod_jstr deviceId); ` +
      '[ -n "$topod_rdev" ] && grep -qF "\\"$topod_rdev\\"" "$topod_devices_file" 2>/dev/null && return 0; ' +
      `topod_rcode=$(head -c ${TOPOD_READINESS_MAX_BYTES} "$topod_rfile" 2>/dev/null | sed -n 's/.*"url"[[:space:]]*:[[:space:]]*"topo:\\/\\/pair?code=\\([^"&]*\\)".*/\\1/p' | head -n 1); ` +
      'if [ -n "$topod_rcode" ]; then ' +
      'case $(( ${#topod_rcode} % 4 )) in 2) topod_rcode="$topod_rcode==" ;; 3) topod_rcode="$topod_rcode=" ;; esac; ' +
      'topod_rdec=$(printf "%s" "$topod_rcode" | tr "_-" "/+" | { base64 -d 2>/dev/null || base64 -D 2>/dev/null; }); ' +
      'topod_inst=$(topod_jstr installationId "$topod_host_inst_file"); [ -n "$topod_inst" ] && case "$topod_rdec" in *"\\"$topod_inst\\""*) return 0 ;; esac; ' +
      'topod_pk=$(topod_jstr publicKeyB64 "$topod_keypair_file"); [ -n "$topod_pk" ] && case "$topod_rdec" in *"\\"$topod_pk\\""*) return 0 ;; esac; fi; ' +
      '{ [ -n "$topod_rdev" ] || [ -n "$topod_rcode" ]; } && return 1; ' +
      `if [ -e "$topod_meta_file" ]; then topod_rrt=$(head -c ${TOPOD_READINESS_MAX_BYTES} "$topod_rfile" 2>/dev/null | topod_jstr runtimeId); [ -n "$topod_rrt" ] && grep -qF "\\"$topod_rrt\\"" "$topod_meta_file" 2>/dev/null; return $?; fi; ` +
      // Cleanly stopped legacy slot with pairing.available:false: boundEndpoint was already probed non-Topo/refused; require same local mount as slot.
      `${args.host.os === 'darwin' ? '' : '[ -n "$topod_pm" ] && '}{ [ -z "$topod_need_reboot_check" ] || [ "$topod_need_reboot_check" = "$topod_pm_file" ]; } && head -c ${TOPOD_READINESS_MAX_BYTES} "$topod_rfile" 2>/dev/null | grep -q '"boundEndpoint"[[:space:]]*:[[:space:]]*"ws://' && topod_path_is_local "$topod_sd" && topod_path_is_local "$topod_ud" && topod_sdev=$(stat ${devFlag} "$topod_sd" 2>/dev/null) && topod_udev=$(stat ${devFlag} "$topod_ud" 2>/dev/null) && [ -n "$topod_sdev" ] && [ "$topod_sdev" = "$topod_udev" ]; };`,
    // Require kernel reboot or verified same-PID-namespace identity before treating topod.lock as dead on Linux.
    ...posixEndedPidNamespaceShellFunction(args.host),
    `topod_inst_lock_dead() { ` +
      'topod_lk_mid=$(topod_jstr machineIdentity "$topod_inst_lock"); ' +
      '{ [ -z "$topod_lk_mid" ] || { [ -n "$topod_lmid" ] && [ "$topod_lk_mid" = "$topod_lmid" ]; }; } || return 1; ' +
      `topod_lkm=$(${fileMtimeExpr('topod_inst_lock')}); ` +
      'case "$topod_lkm:$topod_bt" in [0-9]*:[0-9]*) [ "$topod_lkm" -lt "$topod_bt" ] && return 0 ;; esac; ' +
      `${
        args.host.os === 'darwin'
          ? 'topod_lk_pid=$(sed -n \'s/.*"pid"[[:space:]]*:[[:space:]]*\\([1-9][0-9]*\\).*/\\1/p\' "$topod_inst_lock" 2>/dev/null | head -n 1); case "$topod_lk_pid" in "" | 0* | *[!0-9]* | ??????????*) return 1 ;; esac; topod_pid_state "$topod_lk_pid"; [ $? -eq 1 ]; };'
          : 'topod_lk_bid=$(topod_jstr bootId "$topod_inst_lock"); topod_cur_bid=$(cat /proc/sys/kernel/random/boot_id 2>/dev/null); [ -n "$topod_lk_bid" ] && [ -n "$topod_cur_bid" ] && [ "$topod_lk_bid" != "$topod_cur_bid" ] && return 0; ' +
            'topod_lk_pns=$(topod_jstr linuxPidNs "$topod_inst_lock"); if [ -n "$topod_lk_pns" ]; then [ -n "$topod_pns" ] || return 1; if [ "$topod_lk_pns" != "$topod_pns" ]; then [ -n "$topod_lk_bid" ] && [ "$topod_lk_bid" = "$topod_cur_bid" ] && [ -n "$topod_lk_mid" ] && [ -n "$topod_lmid" ] && topod_pns_ended "$topod_lk_pns"; return $?; fi; else topod_lk_host=$(topod_jstr host "$topod_inst_lock"); { [ -z "$topod_lk_host" ] || [ "$topod_lk_host" = "$topod_lnode" ]; } || return 1; case "$topod_lkm" in [0-9]*) [ "$(($(date +%s) - topod_lkm))" -ge 300 ] || return 1 ;; *) return 1 ;; esac; fi; ' +
            'topod_lk_pid=$(sed -n \'s/.*"pid"[[:space:]]*:[[:space:]]*\\([1-9][0-9]*\\).*/\\1/p\' "$topod_inst_lock" 2>/dev/null | head -n 1); case "$topod_lk_pid" in "" | 0* | *[!0-9]* | ??????????*) return 1 ;; esac; ' +
            'topod_lk_st=$(topod_jstr linuxStartTicks "$topod_inst_lock"); case "$topod_lk_st" in *[!0-9]*) topod_lk_st= ;; esac; topod_pid_state "$topod_lk_pid"; topod_lks=$?; [ "$topod_lks" -eq 1 ] && return 0; [ "$topod_lks" -eq 0 ] && [ -n "$topod_lk_st" ] && { topod_lk_cs=$(topod_pstart "$topod_lk_pid" 2>/dev/null); [ -n "$topod_lk_cs" ] && [ "$topod_lk_cs" != "$topod_lk_st" ]; }; };'
      }`,
    posixProcessAliveShellFunction(),
    // 0 live same-UID, 1 proven absent/zombie, 2 EPERM/unverifiable (foreign UID).
    `topod_pid_state() { topod_pe=$(LC_ALL=C kill -0 "$1" 2>&1) || { case "$topod_pe" in ${POSIX_NO_SUCH_PROCESS_CASE}) return 1;; *) return 2;; esac; }; ` +
      'topod_st=$(ps -o stat= -p "$1" 2>/dev/null) && [ -n "$topod_st" ] || topod_st=$(cat "/proc/$1/stat" 2>/dev/null) && topod_st=${topod_st##*") "}; ' +
      'case "$topod_st" in Z*) return 1;; esac; return 0; };',
    posixProcessArgsShellFunction(),
    `topod_launcher=${args.launcher}; topod_server=${args.server}; topod_standalone=${args.standalone};${args.legacyNodePath !== undefined ? ` topod_legacy_rt=${quotePosixShell(args.legacyNodePath)};` : ''}`,
    posixSlotServerArgsMatchShellFunction(),
    'topod_matches_slot() { { [ "$1" = "$$" ] || [ "$1" = "$PPID" ]; } && return 1; ' +
      'topod_ma=$(topod_args "$1") || return 1; topod_matches_args "$topod_ma"; };',
    posixSlotLivePidShellFunction(),
    // Single universal POSIX mutex (mkdir + host/boot/PID-scoped owner file + start-time identity + rmdir; no unmatched globs for zsh NOMATCH).
    'topod_lock_claim() { topod_oc=$(ls -1 "$1" 2>/dev/null | grep -c "^owner\\."); [ "${topod_oc:-0}" -eq 1 ] && [ -e "$1/$topod_ofile" ]; }; ' +
      'topod_pstart() { if topod_ps=$(cat "/proc/$1/stat" 2>/dev/null); then printf "%s\\n" "${topod_ps##*") "}" | { read -r _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ topod_p20 _ && printf "%s" "$topod_p20"; }; else TZ=UTC LC_ALL=C ps -o lstart= -p "$1" 2>/dev/null; fi; }; ' +
      `topod_guard_abort() { printf "%s\\n" ${TOPOD_LAUNCH_BLOCKED_MARKER}; exit 1; }; topod_fin_boot() { [ -n "$topod_lboot" ] && [ "$topod_flk" = flock ] || return 0; topod_pbt="$topod_pid-boot.tmp.$$"; printf "%s\\n%s\\n" "$topod_lboot" "$topod_lmid" > "$topod_pbt" 2>/dev/null && command mv -f "$topod_pbt" "$topod_pid-boot" 2>/dev/null || { rm -f "$topod_pbt" 2>/dev/null; return 1; }; }; ` +
      'if sleep 0.05 2>/dev/null; then topod_wstep=0.05; else topod_wstep=1; fi; ' +
      `${posixLaunchBootIdentityAssignment(args.host)} ${bootTimeAssignment} ${machineIdAssignment} ${localPathCheckFn} ` +
      'topod_lnode=$(uname -n 2>/dev/null || :); topod_lid=${topod_lmid:-$topod_lnode}; topod_self_start=$(topod_pstart "$$" 2>/dev/null || :); ' +
      'topod_otag=$(printf "%s" "${topod_lid:-local}_${topod_lboot:-noboot}" | tr -c "A-Za-z0-9_-" "_"); topod_ofile="owner.${topod_otag}.$$"; ' +
      'topod_ldir="$topod_llock.d"; topod_ltmp="$topod_llock.tmp.${topod_otag}.$$"; topod_ticket=; topod_spid=; topod_dbt=; topod_pbt=; topod_dbb=; topod_lheld=0; topod_flk=; ' +
      'trap \'rm -f "$topod_ltmp" ${topod_dbt:+"$topod_dbt"} ${topod_pbt:+"$topod_pbt"} ${topod_dbb:+"$topod_dbb"} ${topod_ticket:+"$topod_ticket"} ${topod_spid:+"$topod_spid" "$topod_spid.tmp"} 2>/dev/null; if [ "$topod_lheld" = 1 ]; then rm -f "$topod_ldir/$topod_ofile" 2>/dev/null; rmdir "$topod_ldir" 2>/dev/null; fi; exec 9>&- 2>/dev/null\' EXIT; ' +
      "trap 'exit 129' HUP; trap 'exit 130' INT; trap 'exit 143' TERM; " +
      `topod_lend=$(($(date +%s) + 11)); ${flockAcquire}` +
      'topod_lempty=0; while :; do ' +
      'if mkdir "$topod_ldir" 2>/dev/null; then ' +
      'if printf "%s\\n%s\\n%s\\n%s\\n" "$topod_lboot" "$topod_self_start" "$topod_lid" "$topod_flk" > "$topod_ltmp" 2>/dev/null && { ln "$topod_ltmp" "$topod_ldir/$topod_ofile" 2>/dev/null || { [ ! -e "$topod_ldir/$topod_ofile" ] && command mv "$topod_ltmp" "$topod_ldir/$topod_ofile" 2>/dev/null; }; }; then ' +
      'rm -f "$topod_ltmp" 2>/dev/null; ' +
      'if topod_lock_claim "$topod_ldir"; then topod_lheld=1; break; fi; ' +
      'rm -f "$topod_ldir/$topod_ofile" 2>/dev/null; rmdir "$topod_ldir" 2>/dev/null; ' +
      'else rm -f "$topod_ltmp" 2>/dev/null; rmdir "$topod_ldir" 2>/dev/null; fi; ' +
      'else topod_seen=0; topod_owners=$(ls -1 "$topod_ldir" 2>/dev/null | grep "^owner\\."); ' +
      'if [ -n "$topod_owners" ]; then topod_seen=1; topod_lempty=0; ' +
      'printf "%s\\n" "$topod_owners" | while IFS= read -r topod_on; do topod_of="$topod_ldir/$topod_on"; [ -e "$topod_of" ] || continue; ' +
      'topod_lp=${topod_on##*.}; ' +
      'topod_oh=$(head -n 1 "$topod_of" 2>/dev/null); topod_os=$(sed -n "2p" "$topod_of" 2>/dev/null); topod_omid=$(sed -n "3p" "$topod_of" 2>/dev/null); topod_oflk=$(sed -n "4p" "$topod_of" 2>/dev/null); ' +
      'case "$topod_lp" in "" | 0* | *[!0-9]* | ??????????* ) ;; * ) ' +
      'topod_reclaim=0; ' +
      'if { [ -n "$topod_lboot" ] && [ "$topod_oh" = "$topod_lboot" ] && { { [ -n "$topod_lid" ] && [ "$topod_omid" = "$topod_lid" ]; } || { [ -z "$topod_lmid" ] && topod_path_is_local "$topod_of"; }; }; } || { [ -z "$topod_lboot" ] && [ -z "$topod_oh" ] && topod_path_is_local "$topod_of"; }; then ' +
      'topod_pid_state "$topod_lp"; topod_lps=$?; ' +
      'if [ "$topod_lps" -eq 1 ]; then topod_reclaim=1; ' +
      'elif [ "$topod_lps" -eq 0 ] && [ -n "$topod_os" ]; then topod_cs=$(topod_pstart "$topod_lp" 2>/dev/null); [ -n "$topod_cs" ] && [ "$topod_cs" != "$topod_os" ] && topod_reclaim=1; fi; ' +
      // Kernel flock spans Linux PID namespaces: holding FD 9 proves a same-kernel local flock owner exited; otherwise require reboot.
      `else if [ "$topod_flk" = flock ] && [ "$topod_oflk" = flock ] && [ -n "$topod_lboot" ] && [ "\${topod_oh%:*}" = "\${topod_lboot%:*}" ] && topod_path_is_local "$topod_of"; then topod_reclaim=1; ` +
      `else topod_om=$(${fileMtimeExpr('topod_of')}); ` +
      'case "$topod_om:$topod_bt" in [0-9]*:[0-9]*) [ "$topod_om" -lt "$topod_bt" ] && topod_path_is_local "$topod_of" && topod_reclaim=1 ;; esac; fi; fi; ' +
      'if [ "$topod_reclaim" = 1 ]; then rm -f "$topod_of" 2>/dev/null; rmdir "$topod_ldir" 2>/dev/null; fi;; esac; done; fi; ' +
      'if [ "$topod_seen" = 0 ] && [ -d "$topod_ldir" ]; then ' +
      'topod_lempty=$((topod_lempty + 1)); [ "$topod_lempty" -ge 5 ] && { rmdir "$topod_ldir" 2>/dev/null; topod_lempty=0; }; fi; fi; ' +
      '[ "$(date +%s)" -ge "$topod_lend" ] && topod_guard_abort; ' +
      'sleep "$topod_wstep"; done;',
    // Never replace markers from another host or isolated PID namespace; verify boot+PID-ns identity independently of hostname.
    `topod_pm_file="$topod_pid${TOPOD_PID_MACHINE_FILENAME.slice(TOPOD_PID_FILENAME.length)}";`,
    'topod_pm_boot_file="$topod_pid-boot";',
    'topod_pb=$(head -n 1 "$topod_pm_boot_file" 2>/dev/null); topod_pb_mid=$(sed -n "2p" "$topod_pm_boot_file" 2>/dev/null); topod_pb_st=$(sed -n "3p" "$topod_pm_boot_file" 2>/dev/null); topod_pm=$(cat "$topod_pm_file" 2>/dev/null); ' +
      'topod_need_reboot_check=; ' +
      'if [ -n "$topod_pb" ]; then ' +
      'topod_same_boot=0; ' +
      'if [ -n "$topod_lboot" ] && { [ "$topod_pb" = "$topod_lboot" ] || { [ -n "$topod_pns" ] && case "$topod_pb" in */*) [ "${topod_pb%:*}" = "${topod_lboot%:*}" ] && [ "${topod_pb##*/}" = "$topod_pns" ] ;; *) false ;; esac; }; }; then topod_same_boot=1; fi; ' +
      'if [ "$topod_same_boot" != 1 ] || { [ -n "$topod_pb_mid" ] && [ -n "$topod_lmid" ] && [ "$topod_pb_mid" != "$topod_lmid" ]; }; then topod_need_reboot_check=$topod_pm_boot_file; fi; ' +
      `elif [ -n "$topod_pm" ]; then topod_here=$(${TOPOD_LAUNCH_MACHINE_COMMAND} 2>/dev/null); ` +
      '[ "$topod_pm" != "$topod_here" ] && topod_need_reboot_check=$topod_pm_file; fi; ' +
      'if [ -n "$topod_need_reboot_check" ]; then ' +
      `topod_local_reboot=0; ${localRebootCheck} ` +
      '[ "$topod_local_reboot" = 1 ] || topod_guard_abort; fi;',
    `topod_cur_pid=$(cat ${args.pidFile} 2>/dev/null);`,
    'case "$topod_cur_pid" in "" | 0* | *[!0-9]* | ??????????* ) ;; ' +
      '* ) if [ "$topod_cur_pid" != "$$" ] && [ "$topod_cur_pid" != "$PPID" ]; then ' +
      'topod_pid_state "$topod_cur_pid"; topod_cps=$?; ' +
      'if [ "$topod_cps" -eq 0 ]; then ' +
      'if topod_cur_ma=$(topod_args "$topod_cur_pid"); then ' +
      `if topod_matches_args "$topod_cur_ma"; then printf "%s\\n%s\\n" ${TOPOD_LAUNCH_REUSED_MARKER} "$topod_cur_pid"; exit 0; fi; ` +
      'elif topod_alive "$topod_cur_pid"; then topod_guard_abort; fi; ' +
      'elif [ "$topod_cps" -eq 2 ]; then ' +
      'if ! topod_cur_ma=$(topod_args "$topod_cur_pid") || topod_matches_args "$topod_cur_ma"; then topod_guard_abort; fi; fi; fi;; esac;',
    'topod_slot_live_pid; topod_scan_st=$?;',
    // Defer .topod-pid repair until the caller validates runtime metadata ownership so stale readiness is never promoted to LIVE.
    `if [ "$topod_scan_st" -eq 0 ] && [ -n "$topod_live_pid" ]; then printf "%s\\n%s\\n" ${TOPOD_LAUNCH_REUSED_MARKER} "$topod_live_pid"; exit 0; fi;`,
    'if [ "$topod_scan_st" -eq 2 ]; then topod_guard_abort; fi;',
    // Unmarked slots, legacy .topod-pid-machine, or Linux hosts without PID-ns ID lack namespace identity; probe the data root before replacing markers.
    'if { [ -z "$topod_pb" ] || { [ -r /proc/self/cmdline ] && [ -z "$topod_pns" ]; }; } && [ -z "$topod_need_reboot_check" ]; then ' +
      'topod_leg_probe=$(topod_ns_probe_fn); ' +
      'case "$topod_leg_probe" in CLEAN | REFUSED | MISSING_SOCK) ' +
      'topod_rfile_ready; case $? in 0) topod_legacy_data_owned || topod_guard_abort ;; 2) topod_guard_abort ;; esac; ' +
      'if [ "$topod_leg_probe" = REFUSED ]; then { topod_path_is_local "$topod_meta_file" && { [ ! -e "$topod_inst_lock" ] || { topod_path_is_local "$topod_inst_lock" && topod_inst_lock_dead; }; }; } || topod_guard_abort; fi; ' +
      'if [ "$topod_leg_probe" = MISSING_SOCK ]; then { [ -e "$topod_inst_lock" ] && topod_path_is_local "$topod_inst_lock" && topod_inst_lock_dead; } || topod_guard_abort; fi ;; ' +
      'BAD_META) topod_rfile_ready; case $? in 0) topod_legacy_data_owned || topod_guard_abort ;; 2) topod_guard_abort ;; esac; topod_leg_ok=0; ' +
      `if [ -e "$topod_inst_lock" ]; then if topod_path_is_local "$topod_inst_lock"; then topod_lkm=$(${fileMtimeExpr('topod_inst_lock')}); case "$topod_lkm" in [0-9]*) [ "$(($(date +%s) - topod_lkm))" -gt 30 ] && topod_inst_lock_dead && topod_leg_ok=1 ;; esac; fi; ` +
      `elif [ -e "$topod_meta_file" ] && topod_path_is_local "$topod_meta_file"; then topod_mm=$(${fileMtimeExpr('topod_meta_file')}); case "$topod_mm:$topod_bt" in [0-9]*:[0-9]*) [ "$topod_mm" -lt "$topod_bt" ] && topod_leg_ok=1 ;; esac; fi; [ "$topod_leg_ok" = 1 ] || topod_guard_abort ;; ` +
      '*) topod_guard_abort ;; esac; fi;'
  ]
}

/** Hold the launch lock until the launched PID has exec'd into the server (or exited); only abort proven hung wrappers. */
export function posixWaitForSlotExecCommand(pidExpr: string): string {
  return (
    'topod_eend=$(($(date +%s) + 10)); ' +
    `while [ "$(date +%s)" -lt "$topod_eend" ] && topod_alive ${pidExpr} && ! topod_matches_slot ${pidExpr}; do sleep "\${topod_wstep:-0.05}"; done; ` +
    `if topod_matches_slot ${pidExpr}; then :; ` +
    `elif ! topod_alive ${pidExpr}; then [ ! -e "$topod_inst_lock" ] && [ ! -e "$topod_meta_file" ] && [ ! -s "$topod_rfile" ] && rm -f "$topod_pid-boot" "$topod_data_boot" 2>/dev/null || :; ` +
    `else topod_ea=$(topod_args ${pidExpr} 2>/dev/null); ` +
    'while :; do case "$topod_ea" in " "* | "\t"*) topod_ea=${topod_ea#?} ;; *) break ;; esac; done; ' +
    'case "$topod_ea" in sh\\ * | */sh\\ * | bash\\ * | */bash\\ * | dash\\ * | */dash\\ * | zsh\\ * | */zsh\\ * | ash\\ * | */ash\\ * | ksh\\ * | */ksh\\ *) ' +
    `case "$topod_ea" in *"topod_matches_slot()"* | *"topod-launch"*) kill ${pidExpr} 2>/dev/null || :; rm -f "$topod_pid" 2>/dev/null || :;; esac;; esac; ` +
    'exit 1; fi;'
  )
}
