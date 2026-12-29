import { expect, it } from 'vitest'
import type { DeviceEntry } from '../../rpc/server/pairing/device-entry'
import { findLiveActivityDevice, liveActivityDeviceBinding } from './live-activity-device-binding'

it('binds a hash-only phone to its credential revision and surviving parent pairing', () => {
  const parent: DeviceEntry = {
    deviceId: 'parent',
    name: 'Parent',
    scope: 'mobile',
    pairedAt: 0,
    lastSeenAt: 0,
    tokenHash: 'a'.repeat(64)
  }
  const phone: DeviceEntry = {
    ...parent,
    deviceId: 'phone',
    parentDeviceId: 'parent',
    tokenHash: 'b'.repeat(64),
    credentialRevision: 3
  }
  const binding = liveActivityDeviceBinding(phone)
  expect(findLiveActivityDevice([parent, phone], binding)?.deviceId).toBe('phone')
  expect(findLiveActivityDevice([phone], binding)).toBeNull()
  expect(
    findLiveActivityDevice([parent, { ...phone, tokenHash: 'c'.repeat(64) }], binding)
  ).toBeNull()
  expect(findLiveActivityDevice([parent, { ...phone, credentialRevision: 4 }], binding)).toBeNull()
})
