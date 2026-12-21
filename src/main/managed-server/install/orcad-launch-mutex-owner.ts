import type { RemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'

/**
 * `orcad_owner_gone`: 0 when the launch-mutex owner file being judged (`$orcad_of`, PID
 * `$orcad_lp`, lines `$orcad_oh` boot, `$orcad_os` start, `$orcad_omid` machine, `$orcad_oflk`
 * flock) provably has no live owner, so the guard may remove it.
 * - An owner of this instance (exact boot line) is judged by its PID and start time alone.
 * - An owner naming this boot and PID-namespace id under another PID 1 start (a restarted instance
 *   that got the ended namespace's id back) is judged by its PID first. If that proves nothing (the
 *   PID now names a process we can't signal, or no start time), the cross-instance rules still
 *   apply: a held flock, an ended namespace, an owner file older than this boot.
 * - Any other owner gets only the cross-instance rules.
 */
export function posixLaunchMutexOwnerGoneFunction(
  host: RemoteHostPlatform,
  fileMtimeExpr: (varName: string) => string
): string {
  const endedNamespace =
    host.os === 'darwin'
      ? []
      : ['orcad_owner_ns_ended "$orcad_of" "$orcad_oh" "$orcad_omid" && return 0;']
  return [
    'orcad_owner_gone() {',
    'orcad_omm=0; { { [ -n "$orcad_lid" ] && [ "$orcad_omid" = "$orcad_lid" ]; } || { [ -z "$orcad_lmid" ] && orcad_path_is_local "$orcad_of"; }; } && orcad_omm=1;',
    'orcad_oexact=0; { { [ -n "$orcad_lboot" ] && [ "$orcad_oh" = "$orcad_lboot" ] && [ "$orcad_omm" = 1 ]; } || { [ -z "$orcad_lboot" ] && [ -z "$orcad_oh" ] && orcad_path_is_local "$orcad_of"; }; } && orcad_oexact=1;',
    'if [ "$orcad_oexact" = 1 ] || { [ "$orcad_omm" = 1 ] && orcad_owner_here "$orcad_oh"; }; then',
    'orcad_pid_state "$orcad_lp"; orcad_lps=$?; [ "$orcad_lps" -eq 1 ] && return 0;',
    'if [ "$orcad_lps" -eq 0 ] && [ -n "$orcad_os" ]; then orcad_cs=$(orcad_pstart "$orcad_lp" 2>/dev/null); [ -n "$orcad_cs" ] && [ "$orcad_cs" != "$orcad_os" ] && return 0; fi;',
    '[ "$orcad_oexact" = 1 ] && return 1; fi;',
    // Kernel flock spans Linux PID namespaces: holding FD 9 proves a same-kernel local flock owner exited.
    '[ "$orcad_flk" = flock ] && [ "$orcad_oflk" = flock ] && [ -n "$orcad_lboot" ] && [ "${orcad_oh%:*}" = "${orcad_lboot%:*}" ] && orcad_path_is_local "$orcad_of" && return 0;',
    // Without flock on both sides, a same-kernel owner from an ended WSL PID namespace is still provably gone; otherwise require reboot.
    ...endedNamespace,
    `orcad_om=$(${fileMtimeExpr('orcad_of')});`,
    // A shareable fs (virtiofs) export can carry a foreign owner file; its age never proves the owner gone (#76557).
    'case "$orcad_om:$orcad_bt" in [0-9]*:[0-9]*) [ "$orcad_om" -lt "$orcad_bt" ] && orcad_path_is_local "$orcad_of" && { [ -z "$orcad_fstype" ] || [ "$orcad_fstype" != virtiofs ]; } && return 0 ;; esac; return 1; };'
  ].join(' ')
}
