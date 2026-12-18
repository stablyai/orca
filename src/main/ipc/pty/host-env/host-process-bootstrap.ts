import {
  type HostProcessBootstrap,
  type HostProcessEntryKind,
  withLiveHostProcessToken
} from './host-process-token'

export type { HostProcessBootstrap, HostProcessEntryKind }

/** Call only from host entry bodies, never during module evaluation. */
export function withHostProcessBootstrap<T>(
  entry: HostProcessEntryKind,
  bootstrap: (host: HostProcessBootstrap) => T,
  env: NodeJS.ProcessEnv = process.env
): T {
  return withLiveHostProcessToken(entry, env, bootstrap)
}
