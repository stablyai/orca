import type { DeviceEntry, TokenDeviceEntry } from './device-entry'

/** Plaintext tokens kept only in memory for pending offers and delegated syncs minted this session. */
export class DeviceSessionTokens {
  private readonly tokens = new Map<string, string>()

  get(deviceId: string): string | undefined {
    return this.tokens.get(deviceId)
  }

  keep(deviceId: string, token: string): void {
    this.tokens.set(deviceId, token)
  }

  drop(deviceIds: Iterable<string>): void {
    for (const deviceId of deviceIds) {
      this.tokens.delete(deviceId)
    }
  }

  dropAllExcept(devices: readonly DeviceEntry[]): void {
    if (this.tokens.size === 0) {
      return
    }
    const liveIds = new Set(devices.map((device) => device.deviceId))
    for (const deviceId of this.tokens.keys()) {
      if (!liveIds.has(deviceId)) {
        this.tokens.delete(deviceId)
      }
    }
  }

  /** The offers whose token this process still knows. */
  readableOffers(offers: readonly DeviceEntry[]): TokenDeviceEntry[] {
    const result: TokenDeviceEntry[] = []
    for (const offer of offers) {
      const token = this.tokens.get(offer.deviceId) ?? offer.token
      if (token !== undefined) {
        result.push({ ...offer, token })
      }
    }
    return result
  }
}
