import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { removeTreeSync } from '../../../../../shared/file-write/windows-transient-lock-removal'
import { DeviceRegistry } from './device-registry'
import { DEVICE_REGISTRY_FILENAME } from './mobile-pairing-files'

let dir: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'orca-device-registry-identity-'))
})

afterEach(() => {
  removeTreeSync(dir)
})

const ipad = {
  modelName: 'iPad Pro',
  appName: 'Orca',
  appId: 'com.example.orca',
  buildNumber: '1019'
}

describe('a phone row keeps its declared model and app build', () => {
  it('stores the claim without renaming the row, and refreshes it when the build changes', () => {
    const registry = new DeviceRegistry(dir)
    const phone = registry.addDevice('Mobile 1/2/2026', 'mobile')
    expect(registry.setMobileIdentity(phone.deviceId, ipad)).toBe(true)
    expect(registry.getDevice(phone.deviceId)?.name).toBe('Mobile 1/2/2026')
    registry.setMobileIdentity(phone.deviceId, { ...ipad, buildNumber: '1020' })
    expect(registry.getDevice(phone.deviceId)?.mobileIdentity).toEqual({
      modelName: 'iPad Pro',
      appName: 'Orca',
      appId: 'com.example.orca',
      buildNumber: '1020'
    })
  })

  it('ignores non-mobile rows and unknown ids', () => {
    const registry = new DeviceRegistry(dir)
    const desktop = registry.addDevice('desktop', 'runtime')
    expect(registry.setMobileIdentity(desktop.deviceId, ipad)).toBe(false)
    expect(registry.getDevice(desktop.deviceId)?.mobileIdentity).toBeUndefined()
    expect(registry.setMobileIdentity('missing', ipad)).toBe(false)
  })

  it('survives a reload and loads rows that have none', () => {
    const registry = new DeviceRegistry(dir)
    const old = registry.addDevice('Mobile 1/1/2026', 'mobile')
    const phone = registry.addDevice('Mobile 1/2/2026', 'mobile')
    registry.setMobileIdentity(phone.deviceId, ipad)
    registry.flushPendingLastSeen()
    const rows = JSON.parse(readFileSync(join(dir, DEVICE_REGISTRY_FILENAME), 'utf8'))
    expect(
      rows.find((r: { deviceId: string }) => r.deviceId === old.deviceId).mobileIdentity
    ).toBeUndefined()
    const reloaded = new DeviceRegistry(dir)
    expect(reloaded.getDevice(phone.deviceId)?.mobileIdentity).toEqual(ipad)
    expect(reloaded.getDevice(old.deviceId)?.mobileIdentity).toBeUndefined()
  })

  it('holds a changed claim for the coalesced write instead of saving on the call', () => {
    const registry = new DeviceRegistry(dir)
    const phone = registry.addDevice('Mobile 1/2/2026', 'mobile')
    const fileText = (): string => readFileSync(join(dir, DEVICE_REGISTRY_FILENAME), 'utf8')
    const before = fileText()
    registry.setMobileIdentity(phone.deviceId, ipad)
    registry.setMobileIdentity(phone.deviceId, { ...ipad, buildNumber: '1020' })
    expect(registry.getDevice(phone.deviceId)?.mobileIdentity?.buildNumber).toBe('1020')
    expect(fileText()).toBe(before)
    registry.flushPendingLastSeen()
    expect(fileText()).toContain('1020')
  })

  it('tells the listener about an identity-only change, without a structural one', () => {
    const registry = new DeviceRegistry(dir)
    const phone = registry.addDevice('Mobile 1/2/2026', 'mobile')
    registry.updateLastSeen(phone.deviceId)
    const changes: { labelOnly: boolean }[] = []
    registry.setOnPairedDevicesChanged((change) => changes.push(change))
    registry.setMobileIdentity(phone.deviceId, ipad)
    registry.setMobileIdentity(phone.deviceId, ipad)
    expect(changes).toEqual([{ labelOnly: true }])
  })
})
