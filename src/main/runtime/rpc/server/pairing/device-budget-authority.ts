import type { DeviceEntry } from './device-entry'

export type PairingDeviceLookup = (deviceId: string) => DeviceEntry | null | undefined

function provenance(device: DeviceEntry): string[] {
  return [
    ...new Set(
      [device.parentDeviceId, device.createdByDeviceId, device.forkedFrom].filter(
        (id) => id !== undefined
      )
    )
  ]
}

/** Every recorded delegation and migration edge must retain owner authority. */
export function deviceHasBudgetAuthority(
  device: DeviceEntry,
  lookup?: PairingDeviceLookup
): boolean {
  const stack = [{ device, parents: provenance(device), next: 0 }]
  const active = new Set([device.deviceId])
  const proven = new Set<string>()
  while (stack.length > 0) {
    const frame = stack.at(-1)!
    if (
      frame.device.scope === 'runtime' &&
      (!frame.device.grants?.includes('desktop-control') ||
        frame.device.ephemeral ||
        frame.device.delegatedBrowser)
    ) {
      return false
    }
    const parentId = frame.parents[frame.next++]
    if (parentId === undefined) {
      active.delete(frame.device.deviceId)
      proven.add(frame.device.deviceId)
      stack.pop()
      continue
    }
    if (!parentId || active.has(parentId)) {
      return false
    }
    if (proven.has(parentId)) {
      continue
    }
    const parent = lookup?.(parentId)
    if (!parent || parent.deviceId !== parentId) {
      return false
    }
    active.add(parentId)
    stack.push({ device: parent, parents: provenance(parent), next: 0 })
  }
  return true
}
