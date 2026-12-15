import { isPairedMobileDevice, isSupersededMobileTokenRow, type DeviceEntry } from './device-entry'
import { usesLegacyE2EE } from './device-sighting'

export function carryForwardInFlightSightings(
  written: readonly DeviceEntry[],
  current: readonly DeviceEntry[]
): DeviceEntry[] {
  const byId = new Map(current.map((device) => [device.deviceId, device]))
  return written.map((device) => {
    const live = byId.get(device.deviceId)
    if (!live || live.lastSeenAt <= device.lastSeenAt) {
      return device
    }
    return {
      ...device,
      lastSeenAt: live.lastSeenAt,
      ...(live.lastSourceClass ? { lastSourceClass: live.lastSourceClass } : {}),
      ...(live.legacyE2EEAuthAt !== undefined ? { legacyE2EEAuthAt: live.legacyE2EEAuthAt } : {}),
      name: live.name
    }
  })
}

// Leaves out lastSeenAt and mobile labels: structural changes govern browser rows and relay rosters.
export function pairedDevicesStructuralKeyOf(devices: readonly DeviceEntry[]): string {
  return JSON.stringify(
    devices
      .filter((device) => device.scope === 'runtime' || isPairedMobileDevice(device))
      .map((device) =>
        device.scope === 'runtime'
          ? device.deviceId
          : [device.deviceId, usesLegacyE2EE(device), device.bearerRetired === true]
      )
  )
}

export function pairedDevicesLabelsKeyOf(devices: readonly DeviceEntry[]): string {
  return JSON.stringify(
    devices
      .filter((device) => isPairedMobileDevice(device))
      .map((device) => [device.deviceId, device.name])
  )
}

export function expandRevocationCascade(
  allDevices: readonly DeviceEntry[],
  roots: readonly DeviceEntry[]
): { plan: DeviceEntry[]; revokedIds: Set<string> } {
  const childrenByDeviceId = new Map<string, DeviceEntry[]>()
  for (const device of allDevices) {
    for (const parent of [device.parentDeviceId, device.forkedFrom, device.createdByDeviceId]) {
      if (parent !== undefined) {
        const children = childrenByDeviceId.get(parent)
        if (children) {
          children.push(device)
        } else {
          childrenByDeviceId.set(parent, [device])
        }
      }
    }
  }
  const plan: DeviceEntry[] = []
  const revokedIds = new Set<string>()
  const remaining = [...roots]
  const expand = (): void => {
    for (let index = 0; index < remaining.length; index++) {
      const device = remaining[index]
      if (!revokedIds.has(device.deviceId)) {
        revokedIds.add(device.deviceId)
        plan.push(device)
        for (const child of childrenByDeviceId.get(device.deviceId) ?? []) {
          remaining.push(child)
        }
      }
    }
  }
  expand()
  // Hidden mobile bearer anchors have no separate UI row; revoking their last fork cleans up the anchor, Relay binding, and push registration.
  for (const device of allDevices) {
    if (
      !revokedIds.has(device.deviceId) &&
      isSupersededMobileTokenRow(device, allDevices) &&
      allDevices
        .filter(
          (candidate) =>
            candidate.scope === 'mobile' &&
            candidate.credentialKind === 'device-key' &&
            candidate.ephemeral !== true &&
            candidate.forkedFrom === device.deviceId
        )
        .every((fork) => revokedIds.has(fork.deviceId))
    ) {
      remaining.push(device)
      expand()
    }
  }
  return { plan, revokedIds }
}
