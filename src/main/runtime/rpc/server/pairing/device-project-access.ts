import {
  narrowerProjectAccess,
  restrictedRepoIds,
  sameProjectAccess,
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

/** The same link as its ancestor: an installation's key forked from the link's token row, or a
 *  client its desktop relays. A link minted in a terminal is a link of its own. */
function sameLinkParentIdOf(
  row: DeviceEntry,
  byId: ReadonlyMap<string, DeviceEntry>
): string | undefined {
  return [row.forkedFrom, row.parentDeviceId].find((id) => id !== undefined && byId.has(id))
}

export type ProjectAccessChange =
  | { kind: 'unknown' }
  /** The link whose terminal minted this one reaches less than was asked; nothing was changed. */
  | { kind: 'limited-by-creator' }
  /** `changedIds`: the rows whose effective access differs from before. */
  | { kind: 'changed'; devices: DeviceEntry[]; changedIds: string[] }

/**
 * Gives the link `deviceId` belongs to `access`. Every row of that link takes it, whichever of them
 * was edited. A link minted from one of its terminals keeps its own access, only ever narrowed to the
 * new one, so an edit never widens a link the owner limited separately.
 */
export function planProjectAccessChange(
  devices: readonly DeviceEntry[],
  deviceId: string,
  access: RuntimeProjectAccess
): ProjectAccessChange {
  const byId = new Map(devices.map((row) => [row.deviceId, row]))
  let link = byId.get(deviceId)
  if (!link) {
    return { kind: 'unknown' }
  }
  const climbed = new Set<string>()
  for (;;) {
    climbed.add(link.deviceId)
    const parentId = sameLinkParentIdOf(link, byId)
    if (parentId === undefined || climbed.has(parentId)) {
      break
    }
    link = byId.get(parentId)!
  }
  const next = new Map<string, RuntimeProjectAccess | undefined>([[link.deviceId, access]])
  let grew = true
  while (grew) {
    grew = false
    for (const row of devices) {
      if (next.has(row.deviceId)) {
        continue
      }
      const parentId = sameLinkParentIdOf(row, byId)
      const creatorId = row.createdByDeviceId
      if (parentId !== undefined) {
        if (!next.has(parentId)) {
          continue
        }
        next.set(row.deviceId, next.get(parentId))
      } else if (creatorId !== undefined && next.has(creatorId)) {
        next.set(row.deviceId, narrowerProjectAccess(row.projectAccess, next.get(creatorId)))
      } else {
        continue
      }
      grew = true
    }
  }
  const changed = devices.map((row) =>
    next.has(row.deviceId) && row.projectAccess !== next.get(row.deviceId)
      ? { ...row, projectAccess: next.get(row.deviceId) }
      : row
  )
  const edited = changed.find((row) => row.deviceId === link.deviceId)!
  if (!sameProjectAccess(effectiveProjectAccess(edited, changed), access)) {
    return { kind: 'limited-by-creator' }
  }
  // Only rows that now reach something else: a minted link still capped by its own limit keeps its sockets.
  const after = new Map(changed.map((row) => [row.deviceId, row]))
  const changedIds = [...next.keys()].filter(
    (id) =>
      !sameProjectAccess(
        effectiveProjectAccess(byId.get(id)!, devices),
        effectiveProjectAccess(after.get(id)!, changed)
      )
  )
  return { kind: 'changed', devices: changed, changedIds }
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
