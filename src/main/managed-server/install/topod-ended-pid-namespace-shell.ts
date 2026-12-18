import type { RemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'

/**
 * `topod_pns_ended <ns>`: 0 only when a same-boot lock's PID namespace is shown to have ended, the
 * guard's half of `topodLockHolderPidNamespaceEnded` (the caller has already required matching
 * machine identities on the lock and here). It checks, failing closed on anything unreadable:
 * - this is a WSL guest (interop registration or WSL session env);
 * - the lock is on the same device as `/` (the distro's own disk, not a shared `wsl --mount` disk);
 * - this shell is in the distro instance's top-level PID namespace: a WSL `/init` session process
 *   (SessionLeader or Relay) is visible in /proc, and it and this shell each have one NSpid entry,
 *   so neither sits in a namespace nested below the /proc mount's;
 * - every process this uid owns that still exists is placed: by its namespace link, or, when that
 *   link is unreadable (ptrace denied, as for `systemd --user` on a systemd distro), by a single
 *   NSpid entry in its status, which puts it in this /proc's own namespace (ours, so not `<ns>`).
 *   Our own namespace is among the links, and none is `<ns>`. A namespace started below this one
 *   shows its processes here, so a live holder in a container started inside this instance is
 *   still seen.
 * Off WSL a foreign namespace may be one this cannot see (a container's host), so it never counts.
 * The second argument names the file whose device must be /'s (default: the topod.lock).
 * `topod_owner_ns_ended <file> <boot line> <machine id>` applies the same rule to a launch-mutex owner file.
 */
export function posixEndedPidNamespaceShellFunction(host: RemoteHostPlatform): string[] {
  if (host.os === 'darwin') {
    return []
  }
  return [
    'topod_ns_top() { topod_nsv=$(sed -n "s/^NSpid:[[:space:]]*//p" "$1/status" 2>/dev/null); case "$topod_nsv" in "" | *[!0-9]*) return 1 ;; esac; }; ' +
      'topod_pns_ended() { topod_lkns=$1; { [ -e /proc/sys/fs/binfmt_misc/WSLInterop ] || [ -n "$WSL_DISTRO_NAME" ] || [ -n "$WSL_INTEROP" ]; } || return 1; ' +
      // Same device as /: a home shared on a `wsl --mount` disk can be another distro's too.
      'topod_ldev=$(stat -c %d "${2:-$topod_inst_lock}" 2>/dev/null); [ -n "$topod_ldev" ] && [ "$topod_ldev" = "$(stat -c %d / 2>/dev/null)" ] || return 1; ' +
      'topod_ns_top /proc/self || return 1; topod_ninit=0; set --; ' +
      'for topod_np in /proc/[0-9]*; do ' +
      'if [ "$topod_ninit" = 0 ] && read -r topod_nc 2>/dev/null < "$topod_np/comm"; then case "$topod_nc" in SessionLeader | "Relay("*")") ' +
      '[ "$(tr "\\000" "\\n" 2>/dev/null < "$topod_np/cmdline" | head -n 1)" = /init ] && topod_ns_top "$topod_np" && topod_ninit=1 ;; esac; fi; ' +
      // Why set --: positional words are split the same in sh and zsh; an unquoted list is not.
      '[ -O "$topod_np" ] && set -- "$@" "$topod_np/ns/pid"; done; ' +
      '[ "$topod_ninit" = 1 ] && [ "$#" -gt 0 ] || return 1; ' +
      // One ls reads every link. A link it could not read (ptrace denied, like `systemd --user`) is
      // judged by the world-readable status: one NSpid entry puts the process in this /proc's own
      // namespace, which is ours and not the lock's. Nested (2+ entries) or unreadable status keeps
      // the lock, unless the process has exited since the loop.
      'topod_nsl=$(ls -l "$@" 2>/dev/null); ' +
      'for topod_nl in "$@"; do case "$topod_nsl" in *" $topod_nl -> "*) ;; *) topod_nd=${topod_nl%/ns/pid}; topod_ns_top "$topod_nd" || { [ -e "$topod_nd" ] && return 1; } ;; esac; done; ' +
      'case "$topod_nsl" in *"pid:$topod_pns"*) ;; *) return 1 ;; esac; ' +
      'case "$topod_nsl" in *"pid:$topod_lkns"*) return 1 ;; esac; return 0; }; ' +
      // A launch-mutex owner file from a restarted instance on this kernel: line 1 is its boot/namespace identity, line 3 its machine id.
      'topod_owner_ns_ended() { [ -n "$topod_pns" ] && [ -n "$topod_lboot" ] && [ -n "$topod_lmid" ] && [ "$3" = "$topod_lmid" ] && [ "${2%:*}" = "${topod_lboot%:*}" ] || return 1; ' +
      'case "$2" in */?*) ;; *) return 1 ;; esac; [ "${2##*/}" != "$topod_pns" ] && topod_path_is_local "$1" && topod_pns_ended "${2##*/}" "$1"; };'
  ]
}
