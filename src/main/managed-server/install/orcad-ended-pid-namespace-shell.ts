import type { RemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'

/**
 * `orcad_pns_ended <ns>`: 0 when a same-boot lock's PID namespace provably ended. `wsl --terminate`
 * keeps the VM's boot id but gives the restarted distro a new namespace. One instance's sessions share
 * a namespace and its containers are child namespaces visible in this /proc, so on a WSL guest a
 * namespace no process here is in ended with its instance. Elsewhere it may be one this namespace
 * cannot see (a container's host), so it never counts as ended. Same rule as
 * `orcadLockHolderPidNamespaceEnded` for orcad's own lock acquisition.
 */
export function posixEndedPidNamespaceShellFunction(host: RemoteHostPlatform): string[] {
  if (host.os === 'darwin') {
    return []
  }
  return [
    'orcad_pns_ended() { { [ -e /proc/sys/fs/binfmt_misc/WSLInterop ] || [ -n "$WSL_DISTRO_NAME" ] || [ -n "$WSL_INTEROP" ]; } || return 1; ' +
      // Why ls: one process lists every namespace link. It exits nonzero for links it cannot read
      // (other users' processes, or ones that just exited), so the listing must show our own namespace.
      'orcad_nsl=$(ls -l /proc/[0-9]*/ns/pid 2>/dev/null); ' +
      'case "$orcad_nsl" in *"pid:$orcad_pns"*) ;; *) return 1 ;; esac; ' +
      'case "$orcad_nsl" in *"pid:$1"*) return 1 ;; esac; return 0; };'
  ]
}
