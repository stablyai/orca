import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import type { StoredWebRuntimeEnvironment } from '../../pairing/web-runtime-environment'

type EnvironmentReader = (mode: 'loaded' | 'restore') => StoredWebRuntimeEnvironment | null
let readActiveEnvironment: EnvironmentReader | null = null

export function registerActiveWebEnvironmentReader(reader: EnvironmentReader): void {
  readActiveEnvironment = reader
}

/** Returns the paired web client's active environment, or null on desktop where web-runtime never boots. */
export function getActiveWebEnvironmentOrNull(
  mode: 'loaded' | 'restore' = 'restore'
): StoredWebRuntimeEnvironment | null {
  return readActiveEnvironment ? readActiveEnvironment(mode) : null
}

export function workspaceStatusHostKey(): string {
  const web = getActiveWebEnvironmentOrNull('loaded')
  return web ? `web:${web.id}:${web.pairingRevision ?? web.createdAt}` : 'local'
}

export function ownsWorkspaceStatusCatalog(target: RuntimeClientTarget): boolean {
  return (
    target.kind === 'local' || target.environmentId === getActiveWebEnvironmentOrNull('loaded')?.id
  )
}

// A web client's "local" API is also a remote call. Use the environment transport so it can be pinned.
export function statusRelocationTarget(target: RuntimeClientTarget): RuntimeClientTarget {
  const web = getActiveWebEnvironmentOrNull('loaded')
  return target.kind === 'local' && web ? { kind: 'environment', environmentId: web.id } : target
}
