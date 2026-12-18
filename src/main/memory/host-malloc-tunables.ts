/**
 * glibc keeps the ~70 MB V8 frees after compiling orcad's bundle stranded in its main arena; serving
 * allocations of 16 KB and up from mmap returns them (WSL host orcad 232 -> 192 MB, daemon 79 -> 71 MB
 * at idle, flood throughput unchanged). glibc reads GLIBC_TUNABLES only at exec, so the launch sets it
 * and each host process removes it at once: shells, agents and git must keep the user's malloc.
 */
import {
  assertLiveHostProcessBootstrap,
  type HostProcessBootstrap
} from '../ipc/pty/host-env/host-process-bootstrap'
import type { OrcadLaunchEnvEntry } from '../managed-server/install/orcad-host-transport'

export const HOST_MALLOC_TUNABLES = 'glibc.malloc.mmap_threshold=16384'
export const GLIBC_TUNABLES_ENV = 'GLIBC_TUNABLES'
/** Says the launch, not the user, set GLIBC_TUNABLES; nothing else may be removed. */
export const HOST_MALLOC_TUNABLES_ENV = 'ORCA_HOST_MALLOC_TUNABLES'

let claimed: string | null = null

/** A GLIBC_TUNABLES the user already set (e.g. via WSLENV) wins; the claim then leaves it alone. */
export function hostMallocTunablesLaunchEnv(): OrcadLaunchEnvEntry[] {
  return [
    [GLIBC_TUNABLES_ENV, HOST_MALLOC_TUNABLES, 'keep-existing'],
    [HOST_MALLOC_TUNABLES_ENV, HOST_MALLOC_TUNABLES]
  ]
}

/** Run by each host process entry before it starts any child; gated by `HostProcessBootstrap`. */
export function claimHostMallocTunables(host: HostProcessBootstrap): void {
  assertLiveHostProcessBootstrap(host)
  const value = host.env[HOST_MALLOC_TUNABLES_ENV]
  if (value === undefined) {
    return
  }
  delete host.env[HOST_MALLOC_TUNABLES_ENV]
  if (host.env[GLIBC_TUNABLES_ENV] === value) {
    delete host.env[GLIBC_TUNABLES_ENV]
    claimed = value
  }
}

/** Only the daemon, another host process, inherits what this one claimed. */
export function hostMallocTunablesDaemonEnv(): Record<string, string> {
  return claimed === null
    ? {}
    : { [GLIBC_TUNABLES_ENV]: claimed, [HOST_MALLOC_TUNABLES_ENV]: claimed }
}
