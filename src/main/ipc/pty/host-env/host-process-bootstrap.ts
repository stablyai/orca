import {
  assertLiveHostProcessBootstrap,
  type HostProcessBootstrap,
  type HostProcessEntryKind,
  withLiveHostProcessToken
} from './host-process-token'
import { stripInheritedOrcaIdentityEnv } from './inherited-orca-identity-env'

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
