import type { RemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'

/**
 * `topod_owner_gone`: 0 when the launch-mutex owner file being judged (`$topod_of`, PID
 * `$topod_lp`, lines `$topod_oh` boot, `$topod_os` start, `$topod_omid` machine, `$topod_oflk`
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
      : ['topod_owner_ns_ended "$topod_of" "$topod_oh" "$topod_omid" && return 0;']
  return [
    'topod_owner_gone() {',
    'topod_omm=0; { { [ -n "$topod_lid" ] && [ "$topod_omid" = "$topod_lid" ]; } || { [ -z "$topod_lmid" ] && topod_path_is_local "$topod_of"; }; } && topod_omm=1;',
    'topod_oexact=0; { { [ -n "$topod_lboot" ] && [ "$topod_oh" = "$topod_lboot" ] && [ "$topod_omm" = 1 ]; } || { [ -z "$topod_lboot" ] && [ -z "$topod_oh" ] && topod_path_is_local "$topod_of"; }; } && topod_oexact=1;',
    'if [ "$topod_oexact" = 1 ] || { [ "$topod_omm" = 1 ] && topod_owner_here "$topod_oh"; }; then',
    'topod_pid_state "$topod_lp"; topod_lps=$?; [ "$topod_lps" -eq 1 ] && return 0;',
    'if [ "$topod_lps" -eq 0 ] && [ -n "$topod_os" ]; then topod_cs=$(topod_pstart "$topod_lp" 2>/dev/null); [ -n "$topod_cs" ] && [ "$topod_cs" != "$topod_os" ] && return 0; fi;',
    '[ "$topod_oexact" = 1 ] && return 1; fi;',
    // Kernel flock spans Linux PID namespaces: holding FD 9 proves a same-kernel local flock owner exited.
    '[ "$topod_flk" = flock ] && [ "$topod_oflk" = flock ] && [ -n "$topod_lboot" ] && [ "${topod_oh%:*}" = "${topod_lboot%:*}" ] && topod_path_is_local "$topod_of" && return 0;',
    // Without flock on both sides, a same-kernel owner from an ended WSL PID namespace is still provably gone; otherwise require reboot.
    ...endedNamespace,
    `topod_om=$(${fileMtimeExpr('topod_of')});`,
    'case "$topod_om:$topod_bt" in [0-9]*:[0-9]*) [ "$topod_om" -lt "$topod_bt" ] && topod_path_is_local "$topod_of" && return 0 ;; esac; return 1; };'
  ].join(' ')
}
