import type { ReportedHostDescriptor } from '../host-catalog/host-name-identity'

// Last-known descriptors belong to the native host list.
export function updateHostDescriptor(
  _hostId: string,
  _descriptor: ReportedHostDescriptor
): Promise<void> {
  return Promise.resolve()
}

export function clearPersistedHostInstallation(_hostId: string): Promise<void> {
  return Promise.resolve()
}
