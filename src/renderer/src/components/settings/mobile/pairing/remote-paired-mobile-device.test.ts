import { describe, expect, it } from 'vitest'
import { toPairedMobileDevice } from './remote-paired-mobile-device'

const identity = {
  modelName: 'iPad Pro',
  appName: 'Orca',
  appId: 'com.example.orca',
  buildNumber: '1019'
}

describe('toPairedMobileDevice', () => {
  it('keeps the identity a remote host lists for a phone', () => {
    const row = toPairedMobileDevice({
      deviceId: 'd1',
      name: 'Phone',
      pairedAt: 1,
      lastSeenAt: null,
      identity
    })
    expect(row).toEqual({ deviceId: 'd1', name: 'Phone', pairedAt: 1, lastSeenAt: 0, identity })
  })

  it('leaves identity off for a host or phone that has none', () => {
    const row = toPairedMobileDevice({ deviceId: 'd1', name: 'Phone', pairedAt: 1, lastSeenAt: 5 })
    expect('identity' in row).toBe(false)
  })
})
