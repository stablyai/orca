import {
  GLIBC_TUNABLES_ENV,
  HOST_MALLOC_TUNABLES_ENV,
  rememberDaemonMallocTunables
} from '../../../memory/host-malloc-tunables'
import {
  assertLiveHostProcessBootstrap,
  type HostProcessBootstrap,
  type HostProcessEntryKind,
  withLiveHostProcessToken
} from './host-process-token'
import { stripInheritedOrcaIdentityEnv } from '../../../pty/host-env/inherited-orca-identity-env'

export type { HostProcessBootstrap, HostProcessEntryKind }

/** Call only from host entry bodies, never during module evaluation. */
export function withHostProcessBootstrap<T>(
  entry: HostProcessEntryKind,
  bootstrap: (host: HostProcessBootstrap) => T,
  env: NodeJS.ProcessEnv = process.env
): T {
  return withLiveHostProcessToken(entry, env, bootstrap)
}

export function dropInheritedOrcaIdentityEnv(host: HostProcessBootstrap): void {
  assertLiveHostProcessBootstrap(host)
  const stripped = stripInheritedOrcaIdentityEnv(host.env)
  for (const key of Object.keys(host.env)) {
    if (!Object.hasOwn(stripped, key)) {
      delete host.env[key]
    }
  }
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
    rememberDaemonMallocTunables(value)
  }
}
