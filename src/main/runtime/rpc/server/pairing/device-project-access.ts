import {
  narrowerProjectAccess,
  restrictedRepoIds,
  type RuntimeProjectAccess
} from '../../../../../shared/remote-runtime/pairing/runtime-project-access'
import type { ProjectScope } from '../../callers/rpc-caller-scope'
import type { DeviceEntry } from './device-entry'

function ancestorIdsOf(device: DeviceEntry): string[] {
  return [device.forkedFrom, device.parentDeviceId, device.createdByDeviceId].filter(
    (id): id is string => id !== undefined
  )
}

/** A connection's projects: its own row's, narrowed by every pairing it came from (the token row it
 *  forked from, the desktop that relays it, the client whose terminal minted it). */
export function effectiveProjectAccess(
  device: DeviceEntry,
  devices: readonly DeviceEntry[]
): RuntimeProjectAccess | undefined {
  const byId = new Map(devices.map((row) => [row.deviceId, row]))
  const seen = new Set<string>()
  let access: RuntimeProjectAccess | undefined
  const pending: DeviceEntry[] = [device]
  while (pending.length > 0) {
    const row = pending.pop()!
    if (seen.has(row.deviceId)) {
      continue
    }
    seen.add(row.deviceId)
    access = narrowerProjectAccess(access, row.projectAccess)
    for (const id of ancestorIdsOf(row)) {
      const ancestor = byId.get(id)
      if (ancestor) {
        pending.push(ancestor)
      }
    }
  }
  return access
}

/** `rootId` and every row that came from it, whose access follows the root's when it changes. */
export function projectAccessFamily(devices: readonly DeviceEntry[], rootId: string): Set<string> {
  const family = new Set([rootId])
  let grew = true
  while (grew) {
    grew = false
    for (const row of devices) {
      if (!family.has(row.deviceId) && ancestorIdsOf(row).some((id) => family.has(id))) {
        family.add(row.deviceId)
        grew = true
      }
    }
  }
  return family
}

export type ProjectAccessSource = {
  getDevice(deviceId: string): DeviceEntry | null
  effectiveProjectAccessOf(device: DeviceEntry): RuntimeProjectAccess | undefined
}

/** A device's project scope for its caller scope, or undefined for full access. `current` re-reads
 *  its row, so a stream sees a revoke (no projects) or a widening (null) as soon as it is saved. */
export function projectScopeOfDevice(
  registry: ProjectAccessSource,
  device: DeviceEntry
): ProjectScope | undefined {
  const repoIds = restrictedRepoIds(registry.effectiveProjectAccessOf(device))
  if (repoIds === null) {
    return undefined
  }
  return {
    repoIds,
    current: () => {
      const row = registry.getDevice(device.deviceId)
      return row ? restrictedRepoIds(registry.effectiveProjectAccessOf(row)) : []
    }
  }
}
