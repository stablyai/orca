import {
  restrictedRepoIds,
  type RuntimeProjectAccess
} from '../../../../../shared/remote-runtime/pairing/runtime-project-access'
import type { DeviceEntry } from './device-entry'
import { effectiveProjectAccess, planProjectAccessChange } from './device-project-access'
import { DeviceRegistrySightings } from './device-registry-sightings'

export type ProjectAccessUpdate =
  | { kind: 'unknown' | 'limited-by-creator' }
  | { kind: 'changed'; deviceIds: string[] }

export type ProjectAccessOutcome = ProjectAccessUpdate['kind']

/** Which of the host's projects each paired connection reaches (runtime-project-access.ts). */
export class DeviceRegistryProjectAccess extends DeviceRegistrySightings {
  /** A connection's projects now, narrowed by every pairing it came from; undefined is full access. */
  effectiveProjectAccessOf(device: DeviceEntry): RuntimeProjectAccess | undefined {
    return effectiveProjectAccess(device, this.devices)
  }

  /** Held to some projects now, rather than full access. */
  isProjectScoped(device: DeviceEntry): boolean {
    return restrictedRepoIds(this.effectiveProjectAccessOf(device)) !== null
  }

  /** Sets the projects of the link `deviceId` belongs to (planProjectAccessChange), durably before
   *  returning, and names every row whose effective access changed. A link another writer removed
   *  meanwhile stays removed and reads as unknown. */
  setProjectAccess(deviceId: string, access: RuntimeProjectAccess): ProjectAccessUpdate {
    this.adoptExternalEdits({ fresh: true })
    const plan = planProjectAccessChange(this.devices, deviceId, access)
    if (plan.kind !== 'changed') {
      return plan
    }
    // Rows the plan rewrote keep the request even if another writer changed them since.
    const current = new Map(this.devices.map((row) => [row.deviceId, row]))
    const accessEdits = new Set(
      plan.devices.filter((row) => current.get(row.deviceId) !== row).map((row) => row.deviceId)
    )
    this.devices = this.save(plan.devices, { durable: true, accessEdits })
    if (this.getDevice(deviceId) === null) {
      return { kind: 'unknown' }
    }
    return {
      kind: 'changed',
      deviceIds: plan.changedIds.filter((id) => this.getDevice(id) !== null)
    }
  }
}
