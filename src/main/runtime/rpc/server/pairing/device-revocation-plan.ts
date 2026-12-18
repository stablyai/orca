import { isSupersededMobileTokenRow, type DeviceEntry } from './device-entry'

function planDeviceRevocation(roots: readonly DeviceEntry[], allDevices: readonly DeviceEntry[]) {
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

/** Repeat the cascade against each attempted disk snapshot, before destroying cleanup facts. */
export class DeviceRevocation {
  private readonly queued = new Set<string>()
  private targets: ReturnType<typeof planDeviceRevocation>

  constructor(
    roots: readonly DeviceEntry[],
    private readonly enqueue: (device: DeviceEntry) => boolean
  ) {
    this.targets = planDeviceRevocation(roots, [])
  }

  get plan(): readonly DeviceEntry[] {
    return this.targets.plan
  }

  prepare(devices: readonly DeviceEntry[]): ReadonlySet<string> {
    this.targets = planDeviceRevocation(this.plan, devices)
    const { revokedIds } = this.targets
    // A concurrent sign-in may replace an invite or add a push registration on the same ID.
    for (const device of [...this.plan, ...devices]) {
      if (!revokedIds.has(device.deviceId)) {
        continue
      }
      const binding = device.relayBinding
      const key = JSON.stringify([
        device.deviceId,
        binding?.relayHostId,
        binding?.ownerIdentityKey,
        device.pushRegistration?.registrationId
      ])
      if (!this.queued.has(key)) {
        if (!this.enqueue(device)) {
          throw new Error('Device cleanup could not be queued')
        }
        this.queued.add(key)
      }
    }
    return revokedIds
  }

  complete(devices: readonly DeviceEntry[]): boolean {
    const { revokedIds } = planDeviceRevocation(this.plan, devices)
    return devices.every((d) => !revokedIds.has(d.deviceId))
  }
}
