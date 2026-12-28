import { describe, expect, it } from 'vitest'
import type { DeviceEntry } from './device-entry'
import { listPairedDesktopMobileDevices } from './delegated-phone-server-offers'

const identity = {
  modelName: 'iPad Pro',
  appName: 'Orca',
  appId: 'com.example.orca',
  buildNumber: '1019'
}

describe('listPairedDesktopMobileDevices', () => {
  it('lists the identity a phone declared so a remote Settings view can show it', () => {
    const devices: DeviceEntry[] = [
      { deviceId: 'caller', name: 'desktop', scope: 'runtime', pairedAt: 1, lastSeenAt: 1 },
      {
        deviceId: 'phone',
        name: 'Phone',
        scope: 'mobile',
        pairedAt: 2,
        lastSeenAt: 3,
        createdByDeviceId: 'caller',
        mobileIdentity: identity
      },
      {
        deviceId: 'old-phone',
        name: 'Old',
        scope: 'mobile',
        pairedAt: 1,
        lastSeenAt: 5,
        createdByDeviceId: 'caller'
      }
    ]
    const { devices: listed } = listPairedDesktopMobileDevices(devices, 'caller')
    expect(listed).toEqual([
      { deviceId: 'phone', name: 'Phone', pairedAt: 2, lastSeenAt: 3, identity },
      { deviceId: 'old-phone', name: 'Old', pairedAt: 1, lastSeenAt: 5 }
    ])
  })
})
