import type { RuntimeProjectAccess } from '../../../../../shared/remote-runtime/pairing/runtime-project-access'
import type { DeviceEntry } from './device-entry'
import { effectiveProjectAccess, projectAccessFamily } from './device-project-access'
import { DeviceRegistrySightings } from './device-registry-sightings'

/** Which of the host's projects each paired connection reaches (runtime-project-access.ts). */
export class DeviceRegistryProjectAccess extends DeviceRegistrySightings {
  /** A connection's projects now, narrowed by every pairing it came from; undefined is full access. */
  effectiveProjectAccessOf(device: DeviceEntry): RuntimeProjectAccess | undefined {
    return effectiveProjectAccess(device, this.devices)
  }

  /** Sets `deviceId`'s projects and those of every row that came from it (its forks, relayed phones and
   *  offers it minted), durably before returning. Returns the ids it changed, or null when unknown. */
  setProjectAccess(deviceId: string, access: RuntimeProjectAccess): string[] | null {
    this.adoptExternalEdits({ fresh: true })
    if (!this.getDevice(deviceId)) {
      return null
    }
    const family = projectAccessFamily(this.devices, deviceId)
    this.devices = this.save(
      this.devices.map((device) =>
        family.has(device.deviceId) ? { ...device, projectAccess: access } : device
      ),
      { durable: true }
    )
    return [...family].filter((id) => this.getDevice(id) !== null)
  }
}
