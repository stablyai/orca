import type { RemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'

/**
 * `orcad_pns_ended <ns>`: 0 only when a same-boot lock's PID namespace is shown to have ended, the
 * guard's half of `orcadLockHolderPidNamespaceEnded` (the caller has already required matching
 * machine identities on the lock and here). It checks, failing closed on anything unreadable:
 * - this is a WSL guest (interop registration or WSL session env);
 * - this shell is in the distro instance's top-level PID namespace: a WSL `/init` session process
 *   (SessionLeader or Relay) is visible in /proc, and it and this shell each have one NSpid entry,
 *   so neither sits in a namespace nested below the /proc mount's;
 * - every process this uid owns has a readable namespace link, our own namespace is among them, and
 *   none is in `<ns>`. A namespace started below this one shows its processes here, so a live holder
 *   in a container started inside this instance is still seen.
 * Off WSL a foreign namespace may be one this cannot see (a container's host), so it never counts.
 */
export function posixEndedPidNamespaceShellFunction(host: RemoteHostPlatform): string[] {
  if (host.os === 'darwin') {
    return []
  }
  return [
    'orcad_ns_top() { orcad_nsv=$(sed -n "s/^NSpid:[[:space:]]*//p" "$1/status" 2>/dev/null); case "$orcad_nsv" in "" | *[!0-9]*) return 1 ;; esac; }; ' +
      'orcad_pns_ended() { { [ -e /proc/sys/fs/binfmt_misc/WSLInterop ] || [ -n "$WSL_DISTRO_NAME" ] || [ -n "$WSL_INTEROP" ]; } || return 1; ' +
      'orcad_ns_top /proc/self || return 1; orcad_ninit=0; orcad_nown=; ' +
      'for orcad_np in /proc/[0-9]*; do ' +
      'if [ "$orcad_ninit" = 0 ] && read -r orcad_nc 2>/dev/null < "$orcad_np/comm"; then case "$orcad_nc" in SessionLeader | "Relay("*")") ' +
      '[ "$(tr "\\000" "\\n" 2>/dev/null < "$orcad_np/cmdline" | head -n 1)" = /init ] && orcad_ns_top "$orcad_np" && orcad_ninit=1 ;; esac; fi; ' +
      '[ -O "$orcad_np" ] && orcad_nown="$orcad_nown $orcad_np/ns/pid"; done; ' +
      '[ "$orcad_ninit" = 1 ] && [ -n "$orcad_nown" ] || return 1; ' +
      // One ls reads every link; it fails if any of ours cannot be read (or just exited), which keeps the lock.
      'orcad_nsl=$(ls -l $orcad_nown 2>/dev/null) || return 1; ' +
      'case "$orcad_nsl" in *"pid:$orcad_pns"*) ;; *) return 1 ;; esac; ' +
      'case "$orcad_nsl" in *"pid:$1"*) return 1 ;; esac; return 0; };'
  ]
}
