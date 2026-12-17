import { isSupersededMobileTokenRow, type DeviceEntry } from './device-entry'

export function planDeviceRevocation(
  roots: readonly DeviceEntry[],
  allDevices: readonly DeviceEntry[]
) {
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
  const expandRevocations = (): void => {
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
  expandRevocations()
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
      expandRevocations()
    }
  }
  return { plan, revokedIds }
}
