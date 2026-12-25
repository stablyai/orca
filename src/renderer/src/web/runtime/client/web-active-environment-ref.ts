import type { StoredWebRuntimeEnvironment } from '../../pairing/web-runtime-environment'

type EnvironmentReader = (mode: 'loaded' | 'restore') => StoredWebRuntimeEnvironment | null
let readActiveEnvironment: EnvironmentReader | null = null

export function registerActiveWebEnvironmentReader(reader: EnvironmentReader): () => void {
  const previous = readActiveEnvironment
  readActiveEnvironment = reader
  return () => {
    if (readActiveEnvironment === reader) {
      readActiveEnvironment = previous
    }
  }
}

/** Returns the paired web client's active environment, or null on desktop where web-runtime never boots. */
export function getActiveWebEnvironmentOrNull(
  mode: 'loaded' | 'restore' = 'restore'
): StoredWebRuntimeEnvironment | null {
  return readActiveEnvironment ? readActiveEnvironment(mode) : null
}
