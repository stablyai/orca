import type { StoredWebRuntimeEnvironment } from '../../pairing/web-runtime-environment'

let readActiveEnvironment: (() => StoredWebRuntimeEnvironment | null) | null = null

export function registerActiveWebEnvironmentReader(
  reader: () => StoredWebRuntimeEnvironment | null
): void {
  readActiveEnvironment = reader
}

/** Returns the paired web client's active environment, or null on desktop where web-runtime never boots. */
export function getActiveWebEnvironmentOrNull(): StoredWebRuntimeEnvironment | null {
  return readActiveEnvironment ? readActiveEnvironment() : null
}
