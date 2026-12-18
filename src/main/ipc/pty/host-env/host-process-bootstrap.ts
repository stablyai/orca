// Module-private branded capability proving a host process entry explicitly opted into mutating
// its own process.env. Shared libraries and CLI entries cannot forge it at compile time or runtime (#71704).
const HOST_PROCESS_BOOTSTRAP_BRAND: unique symbol = Symbol('HostProcessBootstrap')

export type HostProcessEntryKind = 'daemon-entry' | 'daemon-relay-entry' | 'orcad-main'

export type HostProcessBootstrap = {
  readonly [HOST_PROCESS_BOOTSTRAP_BRAND]: HostProcessEntryKind
  readonly entry: HostProcessEntryKind
  readonly env: NodeJS.ProcessEnv
}

/** Runs `bootstrap` with a host-only capability bound to `process.env`. Call only from host entry bodies. */
export function withHostProcessBootstrap<T>(
  entry: HostProcessEntryKind,
  bootstrap: (host: HostProcessBootstrap) => T,
  env: NodeJS.ProcessEnv = process.env
): T {
  const capability: HostProcessBootstrap = {
    [HOST_PROCESS_BOOTSTRAP_BRAND]: entry,
    entry,
    env
  }
  return bootstrap(capability)
}
