// Orca's own move must not take a project from a phone that only sees it through another computer,
// nor wait forever for a phone that is long gone.
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { removeTreeSync } from '../../../shared/file-write/windows-transient-lock-removal'
import { DeviceRegistry } from '../../runtime/rpc/server/pairing/device-registry'
import { DEVICE_REGISTRY_FILENAME } from '../../runtime/rpc/server/pairing/mobile-pairing-files'
import { relayedPhoneHold } from './wsl-move-relayed-phones'

const DAY = 24 * 60 * 60_000
let dir: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'orca-relayed-phones-'))
})
afterEach(() => removeTreeSync(dir))

function pairedDesktop(registry: DeviceRegistry) {
  const desktop = registry.addDevice('Desktop', 'runtime')
  registry.updateLastSeen(desktop.deviceId)
  return desktop
}

it('holds for a phone of another computer until it has been away a month', () => {
  const registry = new DeviceRegistry(dir)
  const [phone] = registry.upsertDelegatedMobileDevices(pairedDesktop(registry), [
    { phoneKey: 'phone', name: 'Pixel' }
  ])
  expect(relayedPhoneHold(registry, phone.lastSeenAt + 29 * DAY)).toBe('relayed-phone')
  expect(relayedPhoneHold(registry, phone.lastSeenAt + 31 * DAY)).toBeNull()
})

it('does not hold for paired computers, their own clients or phones paired directly', () => {
  const registry = new DeviceRegistry(dir)
  const direct = registry.addDevice('Direct phone', 'mobile')
  registry.updateLastSeen(direct.deviceId)
  registry.upsertDelegatedMobileDevices(pairedDesktop(registry), [
    { phoneKey: 'laptop', name: 'Laptop', scope: 'runtime' }
  ])
  expect(relayedPhoneHold(registry, direct.pairedAt)).toBeNull()
})

it('does not hold for a phone whose computer is no longer paired', () => {
  const written = new DeviceRegistry(dir)
  const desktop = pairedDesktop(written)
  const [phone] = written.upsertDelegatedMobileDevices(desktop, [
    { phoneKey: 'phone', name: 'Pixel' }
  ])
  const rows = written.listDevices().filter((row) => row.deviceId !== desktop.deviceId)
  writeFileSync(join(dir, DEVICE_REGISTRY_FILENAME), JSON.stringify(rows))
  const registry = new DeviceRegistry(dir)
  expect(registry.getDevice(phone.deviceId)).not.toBeNull()
  expect(relayedPhoneHold(registry, phone.lastSeenAt)).toBeNull()
})

it('holds while the paired devices are not known', () => {
  expect(relayedPhoneHold(null, 0)).toBe('relayed-phone-unreadable')
  writeFileSync(join(dir, DEVICE_REGISTRY_FILENAME), '{')
  expect(relayedPhoneHold(new DeviceRegistry(dir), 0)).toBe('relayed-phone-unreadable')
})
