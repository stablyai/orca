import type { EdgeDevice, EdgeHostOffer } from '@orca-cloud/push-contract/edge-link-messages'
import type { DeviceChange, StoredDevice, StoredHost } from './shard-storage'

// Long enough to outlast any copy of the phone list the gateway read before the delete.
const DELETED_MS = 10 * 60_000
// Allows for clocks that differ between gateway instances.
const OFFER_SKEW_MS = 10_000
// A live host signs in daily, and is offered again each time.
const HOST_KEPT_MS = 3 * 24 * 60 * 60_000

// The phones of this shard's hosts. The gateway's database owns them; these are its copies.
export class ShardDevices {
  private readonly byId = new Map<string, StoredDevice>()
  private readonly hosts = new Map<string, { adoptedAt: number; phones: Set<string> }>()
  private readonly deletedAt = new Map<string, number>()

  constructor(
    stored: { devices: StoredDevice[]; hosts: StoredHost[] },
    private readonly save: (change: DeviceChange) => void,
    private readonly now: () => number = Date.now
  ) {
    for (const { host, adoptedAt } of stored.hosts) {
      this.hosts.set(host, { adoptedAt, phones: new Set() })
    }
    for (const device of stored.devices) {
      this.keep(device)
    }
  }

  get size(): number {
    return this.byId.size
  }

  // False for a host this shard was never offered, or has forgotten. It must sign in again.
  knows(host: string): boolean {
    return this.hosts.has(host)
  }

  get(registrationId: string): StoredDevice | undefined {
    return this.byId.get(registrationId)
  }

  owned(host: string, registrationId: string): StoredDevice | undefined {
    const device = this.byId.get(registrationId)
    return device?.host === host ? device : undefined
  }

  isLive(registrationId: string): boolean {
    return this.byId.get(registrationId)?.dead === false
  }

  // Replaces the host's phones, except one that registered after the list was read.
  adopt({ hostFingerprint: host, devices, readAt }: EdgeHostOffer): void {
    const adoptedAt = this.now()
    const phones = this.hosts.get(host)?.phones ?? new Set()
    this.hosts.set(host, { adoptedAt, phones })
    this.save({ adopt: { host, adoptedAt } })
    const offered = new Set(devices.map((device) => device.registrationId))
    for (const registrationId of phones) {
      const { version } = this.byId.get(registrationId)!
      if (!offered.has(registrationId) && version < readAt - OFFER_SKEW_MS) {
        this.drop(registrationId)
      }
    }
    for (const device of devices) {
      this.put(host, device)
    }
  }

  // A repeat of what is stored writes nothing. A live copy revives a phone marked dead here.
  put(host: string, device: EdgeDevice): void {
    const { registrationId } = device
    const deletedAt = this.deletedAt.get(registrationId)
    const stored = this.byId.get(registrationId)
    if (
      // An unknown host is told to sign in again, and is then offered with all its phones.
      !this.knows(host) ||
      (deletedAt !== undefined && this.now() - deletedAt < DELETED_MS) ||
      (stored && (stored.host !== host || stored.version > device.version))
    ) {
      return
    }
    if (
      stored?.dead === device.dead &&
      stored.version === device.version &&
      stored.token === device.token &&
      stored.platform === device.platform &&
      stored.apnsEnvironment === device.apnsEnvironment
    ) {
      return
    }
    this.store({ ...device, host })
  }

  remove(host: string, registrationId: string): void {
    if (this.byId.get(registrationId) && !this.owned(host, registrationId)) {
      return
    }
    for (const [id, at] of this.deletedAt) {
      if (this.now() - at >= DELETED_MS) {
        this.deletedAt.delete(id)
      }
    }
    this.deletedAt.set(registrationId, this.now())
    this.drop(registrationId)
  }

  // Only the token the provider refused: the phone may have registered a new one meanwhile.
  markDead(sentTo: StoredDevice): void {
    const stored = this.byId.get(sentTo.registrationId)
    if (stored && stored.token === sentTo.token && !stored.dead) {
      this.store({ ...stored, dead: true })
    }
  }

  // Hosts that left for the gateway, or for good.
  forgetOld(): void {
    for (const [host, { adoptedAt, phones }] of this.hosts) {
      if (this.now() - adoptedAt > HOST_KEPT_MS) {
        for (const registrationId of phones) {
          this.drop(registrationId)
        }
        this.hosts.delete(host)
        this.save({ forget: host })
      }
    }
  }

  private keep(device: StoredDevice): void {
    this.byId.set(device.registrationId, device)
    this.hosts.get(device.host)?.phones.add(device.registrationId)
  }

  private store(device: StoredDevice): void {
    this.keep(device)
    this.save({ put: device })
  }

  private drop(registrationId: string): void {
    const device = this.byId.get(registrationId)
    if (device) {
      this.byId.delete(registrationId)
      this.hosts.get(device.host)?.phones.delete(registrationId)
      this.save({ remove: registrationId })
    }
  }
}
