// The brand prevents structural matches. Only the original token is valid during the callback.
const HOST_PROCESS_BOOTSTRAP_BRAND: unique symbol = Symbol('HostProcessBootstrap')

export type HostProcessEntryKind = 'daemon-entry' | 'daemon-relay-entry' | 'orcad-main'

export type HostProcessBootstrap = {
  readonly [HOST_PROCESS_BOOTSTRAP_BRAND]: HostProcessEntryKind
  readonly entry: HostProcessEntryKind
  readonly env: NodeJS.ProcessEnv
}

const liveBootstraps = new WeakSet<HostProcessBootstrap>()

export function assertLiveHostProcessBootstrap(host: HostProcessBootstrap): void {
  if (!liveBootstraps.has(host)) {
    throw new Error('Host process bootstrap requires a live host entry token')
  }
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
  Object.freeze(capability)
  liveBootstraps.add(capability)
  try {
    return bootstrap(capability)
  } finally {
    liveBootstraps.delete(capability)
  }
}
