import { describe, expect, it } from 'vitest'
import type { DeviceEntry } from './device-entry'
import { planDeviceKeyFork } from './device-key-fork'
import { isDirectlyPairedPhone, pairedDeviceTypistOf } from './paired-device-typist'

const row = (deviceId: string, extra: Partial<DeviceEntry> = {}): DeviceEntry => ({
  deviceId,
  name: deviceId,
  scope: 'mobile',
  token: `token-${deviceId}`,
  pairedAt: 1,
  lastSeenAt: 1,
  pairingReach: 'this-computer',
  ...extra
})

const registry = (devices: DeviceEntry[]) => (id: string) =>
  devices.find((device) => device.deviceId === id) ?? null
const direct = (devices: DeviceEntry[], id: string, shares: string[] = []) =>
  isDirectlyPairedPhone(id, registry(devices), (candidate) => shares.includes(candidate))

describe('which phones are the host owner’s own', () => {
  it('keeps a directly paired phone own after it upgrades to a device key', () => {
    const { nextDevices, entry } = planDeviceKeyFork([row('phone')], 'phone', 'key', 'iPhone', 2)
    expect(direct(nextDevices, entry.deviceId)).toBe(true)
  })

  it('never calls a desktop-created phone own, forked or not, even from an older fork row', () => {
    const made = row('phone', { createdByDeviceId: 'desktop', originClientInstanceId: 'inst' })
    const { nextDevices, entry } = planDeviceKeyFork([made], 'phone', 'key', 'iPhone', 2)
    expect(entry).toMatchObject({ createdByDeviceId: 'desktop', originClientInstanceId: 'inst' })
    expect(direct(nextDevices, entry.deviceId)).toBe(false)
    const oldFork = row('fork', { forkedFrom: 'phone' })
    const devices = [made, oldFork, row('desktop', { scope: 'runtime' })]
    expect(direct(devices, 'fork')).toBe(false)
    expect(
      pairedDeviceTypistOf('fork', registry(devices), null, () => ({ id: 'acct', name: 'Me' }))
    ).toMatchObject({ id: 'acct', computer: 'desktop' })
  })

  it('never calls a share device, a dangling fork or a looping fork own', () => {
    expect(direct([row('phone')], 'phone', ['phone'])).toBe(false)
    expect(direct([row('phone'), row('fork', { forkedFrom: 'phone' })], 'fork', ['phone'])).toBe(
      false
    )
    expect(direct([row('fork', { forkedFrom: 'gone' })], 'fork')).toBe(false)
    expect(direct([row('a', { forkedFrom: 'b' }), row('b', { forkedFrom: 'a' })], 'a')).toBe(false)
  })
})
