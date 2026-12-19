import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { removeTreeSync } from '../../../../../shared/file-write/windows-transient-lock-removal'
import { DeviceRegistry } from './device-registry'
import { DEVICE_REGISTRY_FILENAME } from './mobile-pairing-files'

let dir: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'orca-device-registry-exposure-'))
})

afterEach(() => {
  removeTreeSync(dir)
})

/** What the previous release wrote: the row has no exposure mark. */
function writePreUpgradeRegistry(scope: 'mobile' | 'runtime' = 'mobile'): void {
  const row = {
    deviceId: 'old-phone',
    name: 'Old phone',
    token: 'a'.repeat(48),
    scope,
    pairedAt: 1_000,
    lastSeenAt: 2_000
  }
  writeFileSync(join(dir, DEVICE_REGISTRY_FILENAME), JSON.stringify([row]))
}

describe('paired phones with unrecorded exposure', () => {
  it('treats a phone paired before the upgrade as unrecorded across restarts until it is removed', () => {
    writePreUpgradeRegistry()
    expect(new DeviceRegistry(dir).hasPairedClientWithUnrecordedExposure()).toBe(true)

    const restarted = new DeviceRegistry(dir)
    restarted.addDevice('desktop', 'runtime')
    expect(new DeviceRegistry(dir).hasPairedClientWithUnrecordedExposure()).toBe(true)

    restarted.removeDevice('old-phone')
    expect(new DeviceRegistry(dir).hasPairedClientWithUnrecordedExposure()).toBe(false)
  })

  it('treats a browser or remote desktop paired before the upgrade as unrecorded', () => {
    writePreUpgradeRegistry('runtime')
    expect(new DeviceRegistry(dir).hasPairedClientWithUnrecordedExposure()).toBe(true)
  })

  it.each(['mobile', 'runtime'] as const)(
    'records exposure for a %s client paired after the upgrade, across a restart',
    (scope) => {
      const registry = new DeviceRegistry(dir)
      registry.updateLastSeen(registry.addDevice('client', scope).deviceId)

      expect(registry.hasPairedClientWithUnrecordedExposure()).toBe(false)
      expect(new DeviceRegistry(dir).hasPairedClientWithUnrecordedExposure()).toBe(false)
    }
  )

  it('keeps a pre-upgrade phone unrecorded when it moves to a device key', () => {
    writePreUpgradeRegistry()
    const registry = new DeviceRegistry(dir)
    registry.forkDeviceKey('old-phone', 'b'.repeat(44), 'Old phone')
    registry.removeDevice('old-phone')

    expect(new DeviceRegistry(dir).hasPairedClientWithUnrecordedExposure()).toBe(true)
  })

  it('treats an unreadable registry as unrecorded', () => {
    writeFileSync(join(dir, DEVICE_REGISTRY_FILENAME), '{not json')
    expect(new DeviceRegistry(dir).hasPairedClientWithUnrecordedExposure()).toBe(true)
    expect(readFileSync(join(dir, DEVICE_REGISTRY_FILENAME), 'utf8')).toBe('{not json')
  })
})
