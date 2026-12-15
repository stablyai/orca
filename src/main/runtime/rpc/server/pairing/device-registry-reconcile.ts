import { isSupersededMobileTokenRow, type DeviceEntry } from './device-entry'

export function carryForwardInFlightSightings(
  written: readonly DeviceEntry[],
  current: readonly DeviceEntry[]
): DeviceEntry[] {
  const byId = new Map(current.map((device) => [device.deviceId, device]))
  return written.map((device) => {
    const live = byId.get(device.deviceId)
    if (!live) {
      return device
    }
    const lastSeenAt = Math.max(device.lastSeenAt, live.lastSeenAt)
    const lastSourceClass = live.lastSourceClass ?? device.lastSourceClass
    const legacyE2EEAuthAt = live.legacyE2EEAuthAt
    if (
      lastSeenAt === device.lastSeenAt &&
      lastSourceClass === device.lastSourceClass &&
      legacyE2EEAuthAt === device.legacyE2EEAuthAt &&
      live.name === device.name
    ) {
      return device
    }
    const { legacyE2EEAuthAt: _prev, ...rest } = device
    return {
      ...rest,
      lastSeenAt,
      ...(lastSourceClass !== undefined ? { lastSourceClass } : {}),
      ...(legacyE2EEAuthAt !== undefined ? { legacyE2EEAuthAt } : {}),
      name: live.name
    }
  })
}

export function expandRevocationCascade(
  allDevices: readonly DeviceEntry[],
  roots: readonly DeviceEntry[]
): { plan: DeviceEntry[]; revokedIds: Set<string> } {
  const childrenByDeviceId = new Map<string, DeviceEntry[]>()
  for (const device of allDevices) {
    for (const parent of [device.parentDeviceId, device.forkedFrom, device.createdByDeviceId]) {
      if (parent !== undefined) {
        const list = childrenByDeviceId.get(parent) ?? []
        list.push(device)
        childrenByDeviceId.set(parent, list)
      }
    }
  }
  const plan: DeviceEntry[] = []
  const revokedIds = new Set<string>()
  const remaining = [...roots]
  const expand = (): void => {
    for (let i = 0; i < remaining.length; i++) {
      const device = remaining[i]
      if (!revokedIds.has(device.deviceId)) {
        revokedIds.add(device.deviceId)
        plan.push(device)
        remaining.push(...(childrenByDeviceId.get(device.deviceId) ?? []))
      }
    }
  }
  expand()
  for (const device of allDevices) {
    if (
      !revokedIds.has(device.deviceId) &&
      isSupersededMobileTokenRow(device, allDevices) &&
      allDevices
        .filter(
          (c) =>
            c.scope === 'mobile' &&
            c.credentialKind === 'device-key' &&
            c.ephemeral !== true &&
            c.forkedFrom === device.deviceId
        )
        .every((fork) => revokedIds.has(fork.deviceId))
    ) {
      remaining.push(device)
      expand()
    }
  }
  return { plan, revokedIds }
}
