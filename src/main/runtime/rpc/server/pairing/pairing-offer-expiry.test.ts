import { describe, expect, it } from 'vitest'
import type { DeviceEntry } from './device-entry'
import { reusablePairingOffer } from './pairing-offer-expiry'

const NOW = 1_800_000_000_000
const MINUTE = 60_000

function offer(offerExpiresAt?: number): DeviceEntry {
  return {
    deviceId: 'offer-1',
    name: 'CLI',
    scope: 'runtime',
    token: 'unused',
    pairedAt: NOW - MINUTE,
    lastSeenAt: 0,
    ...(offerExpiresAt === undefined ? {} : { offerExpiresAt })
  }
}

describe('reusablePairingOffer', () => {
  // Security: a link asked to die in 10 minutes must not be one that still works in a week.
  it('only hands out an unused offer made for the lifetime asked for', () => {
    const weekLong = offer(NOW + 7 * 24 * 60 * MINUTE)
    const forever = offer()
    const nineMinutesLeft = offer(NOW + 9 * MINUTE)

    expect(reusablePairingOffer([weekLong], [], 10 * MINUTE, undefined, NOW)).toBeNull()
    expect(reusablePairingOffer([forever], [], 10 * MINUTE, undefined, NOW)).toBeNull()
    expect(reusablePairingOffer([nineMinutesLeft], [], 10 * MINUTE, undefined, NOW)).toBe(
      nineMinutesLeft
    )
    // A week-long link must not be one that lapses in nine minutes.
    expect(
      reusablePairingOffer([nineMinutesLeft], [], 7 * 24 * 60 * MINUTE, undefined, NOW)
    ).toBeNull()
  })
})
