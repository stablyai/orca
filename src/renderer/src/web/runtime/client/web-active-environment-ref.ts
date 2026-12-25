import type { StoredWebRuntimeEnvironment } from '../../pairing/web-runtime-environment'

type EnvironmentReader = (mode: 'loaded' | 'restore') => StoredWebRuntimeEnvironment | null
const registrations: { reader: EnvironmentReader }[] = []

export function registerActiveWebEnvironmentReader(reader: EnvironmentReader): () => void {
  const registration = { reader }
  registrations.push(registration)
  return () => {
    const index = registrations.indexOf(registration)
    if (index !== -1) {
      registrations.splice(index, 1)
    }
  }
}

/** Returns the paired web client's active environment, or null on desktop where web-runtime never boots. */
export function getActiveWebEnvironmentOrNull(
  mode: 'loaded' | 'restore' = 'restore'
): StoredWebRuntimeEnvironment | null {
  return registrations.at(-1)?.reader(mode) ?? null
}
