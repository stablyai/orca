import type { EdgeDevice } from '@orca-cloud/push-contract/edge-link-messages'
import type { DeviceChange, StoredDevice } from './shard-storage'

// Long enough to outlast any copy of the phone list the gateway read before the delete.
const DELETED_MS = 10 * 60_000

// The phones of this shard's hosts. The gateway's database owns them; these are its copies.
export class ShardDevices {
  private readonly byId = new Map<string, StoredDevice>()
  private readonly deletedAt = new Map<string, number>()

  constructor(
    stored: StoredDevice[],
    private readonly save: (change: DeviceChange) => void,
    private readonly now: () => number = Date.now
  ) {
    for (const device of stored) {
      this.byId.set(device.registrationId, device)
    }
  }

  get size(): number {
    return this.byId.size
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

  // A repeat of what is stored writes nothing. A live copy revives a phone marked dead here.
  put(host: string, device: EdgeDevice): void {
    const { registrationId } = device
    const deletedAt = this.deletedAt.get(registrationId)
    const stored = this.byId.get(registrationId)
    if (
      (deletedAt !== undefined && this.now() - deletedAt < DELETED_MS) ||
      (stored && (stored.host !== host || stored.version > device.version))
    ) {
      return
    }
    if (
      stored?.dead === device.dead &&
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
    if (this.byId.delete(registrationId)) {
      this.save({ remove: registrationId })
    }
  }

  // Only the token the provider refused: the phone may have registered a new one meanwhile.
  markDead(sentTo: StoredDevice): void {
    const stored = this.byId.get(sentTo.registrationId)
    if (stored && stored.token === sentTo.token && !stored.dead) {
      this.store({ ...stored, dead: true })
    }
  }

  private store(device: StoredDevice): void {
    this.byId.set(device.registrationId, device)
    this.save({ put: device })
  }
}
