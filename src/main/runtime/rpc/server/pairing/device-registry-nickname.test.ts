import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { DeviceRegistry } from './device-registry'
import { planDeviceKeyFork } from './device-key-fork'
import { DeviceRegistryWriter } from './device-registry-disk-merge'
import { DEVICE_REGISTRY_FILENAME } from './mobile-pairing-files'

const directories: string[] = []
afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

it('preserves a local nickname through reload and key migration, and resets only the nickname', () => {
  const directory = mkdtempSync(join(tmpdir(), 'orca-device-nickname-'))
  directories.push(directory)
  const registry = new DeviceRegistry(directory)
  const phone = registry.addDevice('Mobile 12/9/2026', 'mobile')
  expect(registry.setMobileDeviceNickname(phone.deviceId, 'Not paired yet')).toBe(false)
  registry.updateLastSeen(phone.deviceId)
  const runtime = registry.addDevice('Desktop', 'runtime')
  registry.updateLastSeen(runtime.deviceId)
  expect(registry.setMobileDeviceNickname(runtime.deviceId, 'Not a phone')).toBe(false)
  expect(registry.setMobileDeviceNickname(phone.deviceId, ' Work iPad\u202e\u0007 ')).toBe(true)
  const reopened = new DeviceRegistry(directory)
  expect(reopened.getDevice(phone.deviceId)).toMatchObject({
    name: 'Mobile 12/9/2026',
    nickname: 'Work iPad'
  })
  expect(reopened.validateToken(phone.token)?.deviceId).toBe(phone.deviceId)

  const keyed = reopened.forkDeviceKey(
    phone.deviceId,
    Buffer.alloc(32, 7).toString('base64'),
    'iPad'
  )
  const migrated = new DeviceRegistry(directory)
  expect(migrated.getDevice(keyed.deviceId)).toMatchObject({ name: 'iPad', nickname: 'Work iPad' })
  expect(migrated.setMobileDeviceNickname(keyed.deviceId, null)).toBe(true)
  const reset = new DeviceRegistry(directory).getDevice(keyed.deviceId)
  expect(reset?.nickname).toBeUndefined()
  expect(reset).toMatchObject({
    devicePublicKeyB64: Buffer.alloc(32, 7).toString('base64'),
    credentialKind: 'device-key',
    name: 'iPad'
  })
})

it('keeps nickname edits when another registry flushes an older sighting', () => {
  const directory = mkdtempSync(join(tmpdir(), 'orca-device-nickname-merge-'))
  directories.push(directory)
  const owner = new DeviceRegistry(directory)
  const phone = owner.addDevice('iPad', 'mobile')
  owner.updateLastSeen(phone.deviceId)
  const stale = new DeviceRegistry(directory)
  owner.setMobileDeviceNickname(phone.deviceId, 'Work iPad')
  stale.updateLastSeen(phone.deviceId)
  expect(new DeviceRegistry(directory).getDevice(phone.deviceId)?.nickname).toBe('Work iPad')
  owner.setMobileDeviceNickname(phone.deviceId, null)
  stale.updateLastSeen(phone.deviceId)
  expect(new DeviceRegistry(directory).getDevice(phone.deviceId)?.nickname).toBeUndefined()
})

it('inherits the current nickname when a stale registry migrates a device key', () => {
  const directory = mkdtempSync(join(tmpdir(), 'orca-device-nickname-fork-'))
  directories.push(directory)
  const owner = new DeviceRegistry(directory)
  const phone = owner.addDevice('iPad', 'mobile')
  owner.updateLastSeen(phone.deviceId)
  const stale = new DeviceRegistry(directory)
  owner.setMobileDeviceNickname(phone.deviceId, 'Work iPad')
  const key = Buffer.alloc(32, 8).toString('base64')
  const fork = stale.forkDeviceKey(phone.deviceId, key, 'iPad')
  expect(fork.nickname).toBe('Work iPad')
  expect(new DeviceRegistry(directory).getDevice(fork.deviceId)?.nickname).toBe('Work iPad')

  owner.setMobileDeviceNickname(fork.deviceId, 'Travel iPad')
  expect(stale.forkDeviceKey(phone.deviceId, key, 'iPad').nickname).toBe('Travel iPad')
  owner.setMobileDeviceNickname(fork.deviceId, null)
  expect(stale.forkDeviceKey(phone.deviceId, key, 'iPad').nickname).toBeUndefined()
})

it.each(['Work iPad', null])(
  'reconciles a concurrent legacy nickname change to %s during fork planning',
  (nickname) => {
    const directory = mkdtempSync(join(tmpdir(), 'orca-device-nickname-fork-save-'))
    directories.push(directory)
    const owner = new DeviceRegistry(directory)
    const phone = owner.addDevice('iPad', 'mobile')
    owner.updateLastSeen(phone.deviceId)
    owner.setMobileDeviceNickname(phone.deviceId, 'Previous name')
    const writer = new DeviceRegistryWriter(join(directory, DEVICE_REGISTRY_FILENAME))
    const before = writer.read().devices
    const planned = planDeviceKeyFork(
      before,
      phone.deviceId,
      Buffer.alloc(32, 9).toString('base64'),
      'iPad',
      1_797_033_600_000
    )
    owner.setMobileDeviceNickname(phone.deviceId, nickname)
    expect(
      writer
        .write(before, planned.nextDevices)
        .find((device) => device.deviceId === planned.entry.deviceId)?.nickname
    ).toBe(nickname ?? undefined)

    owner.setMobileDeviceNickname(planned.entry.deviceId, 'Travel iPad')
    writer.write(before, before)
    expect(new DeviceRegistry(directory).getDevice(planned.entry.deviceId)?.nickname).toBe(
      'Travel iPad'
    )
    owner.setMobileDeviceNickname(planned.entry.deviceId, null)
    writer.write(before, before)
    expect(
      new DeviceRegistry(directory).getDevice(planned.entry.deviceId)?.nickname
    ).toBeUndefined()
  }
)

it('refuses a stale rename after another registry replaces the visible token row with a key fork', () => {
  const directory = mkdtempSync(join(tmpdir(), 'orca-device-nickname-superseded-'))
  directories.push(directory)
  const owner = new DeviceRegistry(directory)
  const phone = owner.addDevice('iPad', 'mobile')
  owner.updateLastSeen(phone.deviceId)
  owner.setMobileDeviceNickname(phone.deviceId, 'Work iPad')
  const stale = new DeviceRegistry(directory)
  const keyed = owner.forkDeviceKey(phone.deviceId, Buffer.alloc(32, 11).toString('base64'), 'iPad')
  expect(stale.setMobileDeviceNickname(phone.deviceId, 'Invisible rename')).toBe(false)
  expect(stale.setMobileDeviceNickname(phone.deviceId, 'Work iPad')).toBe(false)
  expect(stale.setMobileDeviceNickname(phone.deviceId, null)).toBe(false)
  expect(stale.setMobileDeviceNickname(keyed.deviceId, 'Travel iPad')).toBe(true)
  const reopened = new DeviceRegistry(directory)
  expect(reopened.getDevice(phone.deviceId)?.nickname).toBe('Work iPad')
  expect(reopened.getDevice(keyed.deviceId)?.nickname).toBe('Travel iPad')
})
