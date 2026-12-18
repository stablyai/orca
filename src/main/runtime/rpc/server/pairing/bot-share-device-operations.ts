import type { BotShareDevice } from './bot-share-device-row'

type DeviceKey = Pick<
  BotShareDevice,
  'botId' | 'accountId' | 'parentDeviceId' | 'devicePublicKeyB64'
>
type Matches = (key: DeviceKey) => boolean

type PendingOffer = {
  key: DeviceKey
  originalId?: string
  revoked: boolean
  installing?: Promise<boolean>
}

function sameDevice(key: DeviceKey): Matches {
  return (row) =>
    row.botId === key.botId &&
    row.accountId === key.accountId &&
    row.parentDeviceId === key.parentDeviceId &&
    row.devicePublicKeyB64 === key.devicePublicKeyB64
}

/** A Relay owner change replaces the ID while the grant, parent and key stay the same. */
export class BotShareDeviceOperations {
  private readonly pending = new Set<PendingOffer>()
  private readonly revoking = new Set<Matches>()

  constructor(private readonly list: () => readonly BotShareDevice[]) {}

  assertWritable(key: DeviceKey): void {
    for (const matches of this.revoking) {
      if (matches(key)) {
        throw new Error('share_device_revoked')
      }
    }
  }

  async offer<T>(
    key: DeviceKey,
    run: (
      assertActive: () => void,
      install: (put: () => Promise<boolean>) => Promise<boolean>
    ) => Promise<T>
  ): Promise<T> {
    this.assertWritable(key)
    const originalId = this.list().find(sameDevice(key))?.deviceId
    const pending: PendingOffer = { key, originalId, revoked: false }
    this.pending.add(pending)
    const assertActive = () => {
      if (pending.revoked) {
        throw new Error('share_device_revoked')
      }
    }
    try {
      const result = await run(assertActive, (put) => {
        assertActive()
        pending.installing = put()
        return pending.installing
      })
      assertActive()
      return result
    } finally {
      this.pending.delete(pending)
    }
  }

  phone(parentDeviceId: string, deviceId: string): Matches | null {
    const phone = this.list().find(
      (row) => row.deviceId === deviceId || row.retiredBinding?.relayDeviceId === deviceId
    )
    // Once the offer returns, cleanup of its old ID must leave the new grant alone.
    const key = phone ?? [...this.pending].find((offer) => offer.originalId === deviceId)?.key
    return key?.parentDeviceId === parentDeviceId ? sameDevice(key) : null
  }

  async revoke(
    matches: Matches,
    remove: (rows: BotShareDevice[]) => Promise<boolean>
  ): Promise<boolean> {
    this.revoking.add(matches)
    try {
      const installs: Promise<boolean>[] = []
      for (const offer of this.pending) {
        if (matches(offer.key)) {
          offer.revoked = true
          if (offer.installing) {
            installs.push(offer.installing)
          }
        }
      }
      // A cloud DELETE must follow any PUT already sent for the replacement.
      await Promise.allSettled(installs)
      return (await remove(this.list().filter(matches))) && !this.list().some(matches)
    } finally {
      this.revoking.delete(matches)
    }
  }
}
