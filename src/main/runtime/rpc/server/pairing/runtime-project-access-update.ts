import type { RuntimeProjectAccess } from '../../../../../shared/remote-runtime/pairing/runtime-project-access'
import type { DeviceRegistry } from './device-registry'
import type { ProjectAccessOutcome } from './device-registry-project-access'

/** Changes which projects a runtime link reaches, for it and every row that came from it. Their
 *  live sockets close, so streams admitted under the old scope end and the clients reconnect under
 *  the new one; requests already re-read the row each time. */
export function applyRuntimeProjectAccess(
  registry: DeviceRegistry | null | undefined,
  deviceId: string,
  access: RuntimeProjectAccess,
  disconnect: (deviceId: string) => void,
  onChanged: () => void
): ProjectAccessOutcome {
  if (registry?.getDevice(deviceId)?.scope !== 'runtime') {
    return 'unknown'
  }
  const update = registry.setProjectAccess(deviceId, access)
  if (update.kind === 'changed') {
    update.deviceIds.forEach(disconnect)
    onChanged()
  }
  return update.kind
}
