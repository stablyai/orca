import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { removeTreeSync } from '../../../../../shared/file-write/windows-transient-lock-removal'
import { parseMobileDeviceIdentity } from '../../../../../shared/remote-runtime/pairing/mobile-device-identity-contract'
import { DeviceRegistry } from './device-registry'
import { DEVICE_REGISTRY_FILENAME } from './mobile-pairing-files'

let dir: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'orca-device-registry-identity-'))
})

afterEach(() => {
  removeTreeSync(dir)
})

const iphone = {
  deviceName: 'Test iPhone',
  appName: 'Orca',
  appId: 'com.example.orca.mobile',
  buildNumber: '42'
}

describe('mobile device identity', () => {
  it('drops malformed fields and keeps nothing for junk', () => {
    expect(parseMobileDeviceIdentity({ deviceName: 3, appName: 'Orca', extra: 'x' })).toEqual({
      appName: 'Orca'
    })
    expect(parseMobileDeviceIdentity('nope')).toBeNull()
    expect(parseMobileDeviceIdentity({ deviceName: 'x'.repeat(200) })).toBeNull()
  })

  it('renames a default-named phone and refreshes the label when the claim changes', () => {
    const registry = new DeviceRegistry(dir)
    const phone = registry.addDevice('Mobile 1/3/2026', 'mobile')
    expect(registry.setMobileIdentity(phone.deviceId, iphone)).toBe(true)
    expect(registry.getDevice(phone.deviceId)?.name).toBe('Test iPhone · Orca')
    registry.setMobileIdentity(phone.deviceId, {
      ...iphone,
      deviceName: 'Test iPhone 2'
    })
    expect(registry.getDevice(phone.deviceId)?.name).toBe('Test iPhone 2 · Orca')
    expect(registry.getDevice(phone.deviceId)?.mobileIdentity?.buildNumber).toBe('42')
  })

  it('keeps a name that was set by hand', () => {
    const registry = new DeviceRegistry(dir)
    const phone = registry.addDevice('Kitchen iPad', 'mobile')
    registry.setMobileIdentity(phone.deviceId, iphone)
    const row = registry.getDevice(phone.deviceId)
    expect(row?.name).toBe('Kitchen iPad')
    expect(row?.mobileIdentity?.appName).toBe('Orca')
  })

  it('ignores non-mobile rows and unknown ids', () => {
    const registry = new DeviceRegistry(dir)
    const desktop = registry.addDevice('desktop', 'runtime')
    expect(registry.setMobileIdentity(desktop.deviceId, iphone)).toBe(false)
    expect(registry.setMobileIdentity('missing', iphone)).toBe(false)
  })

  it('persists the claim additively and loads rows that have none', () => {
    const registry = new DeviceRegistry(dir)
    const old = registry.addDevice('Mobile 1/1/2026', 'mobile')
    const phone = registry.addDevice('Mobile 1/2/2026', 'mobile')
    registry.setMobileIdentity(phone.deviceId, iphone)
    const rows = JSON.parse(readFileSync(join(dir, DEVICE_REGISTRY_FILENAME), 'utf8'))
    expect(
      rows.find((r: { deviceId: string }) => r.deviceId === old.deviceId).mobileIdentity
    ).toBeUndefined()
    const reloaded = new DeviceRegistry(dir)
    expect(reloaded.getDevice(phone.deviceId)?.mobileIdentity).toEqual(iphone)
    expect(reloaded.getDevice(old.deviceId)?.mobileIdentity).toBeUndefined()
  })
})
