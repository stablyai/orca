// An admin's device removal on the host (or the pairing CLI's add) lands in the file while orcad
// runs; a later save from orcad's memory must never resurrect a removed device.
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { removeTreeSync } from '../../../../../shared/file-write/windows-transient-lock-removal'
import { DeviceRegistry } from './device-registry'
import { DEVICE_REGISTRY_FILENAME } from './mobile-pairing-files'

let dir: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'orca-device-registry-edit-'))
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  removeTreeSync(dir)
})

function fileIds(): string[] {
  const rows: { deviceId: string }[] = JSON.parse(
    readFileSync(join(dir, DEVICE_REGISTRY_FILENAME), 'utf8')
  )
  return rows.map((row) => row.deviceId)
}

/** What an admin does on the host: drop one row from the file, outside orcad. */
function removeOnDisk(deviceId: string): void {
  const path = join(dir, DEVICE_REGISTRY_FILENAME)
  const rows: { deviceId: string }[] = JSON.parse(readFileSync(path, 'utf8'))
  writeFileSync(path, JSON.stringify(rows.filter((row) => row.deviceId !== deviceId)))
}

/** A registry with two devices that have both connected once, so later sightings are deferred. */
function pairedRegistry() {
  const registry = new DeviceRegistry(dir)
  const desktop = registry.addDevice('desktop', 'runtime')
  const phone = registry.addDevice('phone', 'mobile')
  registry.updateLastSeen(desktop.deviceId)
  registry.updateLastSeen(phone.deviceId)
  return { registry, desktop, phone }
}

describe('device registry saves over an externally edited file', () => {
  it('keeps a device removed on disk removed through a pending lastSeen flush', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { registry, desktop, phone } = pairedRegistry()
    registry.updateLastSeenDeferred(desktop.deviceId)

    removeOnDisk(desktop.deviceId)
    await vi.advanceTimersByTimeAsync(61_000)

    await vi.waitFor(() => expect(registry.getDevice(desktop.deviceId)).toBeNull())
    expect(fileIds()).toEqual([phone.deviceId])
    expect(registry.validateToken(desktop.token)).toBeNull()
  })

  it('keeps a device another writer added, and removes what this process removes', () => {
    const { registry, desktop, phone } = pairedRegistry()
    // E.g. the pairing CLI on the host, writing through its own registry instance.
    const added = new DeviceRegistry(dir).addDevice('cli pairing', 'runtime')

    registry.removeDevice(phone.deviceId)

    expect(fileIds()).toEqual([desktop.deviceId, added.deviceId])
    expect(registry.getDevice(added.deviceId)).not.toBeNull()
  })

  // Review of #35483: a stale writer (an old orcad's flush during an upgrade overlap) puts back a
  // device this process revoked; the next save must not adopt it.
  it('never re-adopts a device this process removed when a stale writer puts it back', () => {
    const { registry, desktop, phone } = pairedRegistry()
    const path = join(dir, DEVICE_REGISTRY_FILENAME)
    const snapshot = readFileSync(path, 'utf8')

    expect(registry.removeDevice(desktop.deviceId)).toBe(true)
    writeFileSync(path, snapshot)
    registry.updateLastSeen(phone.deviceId)

    expect(fileIds()).toEqual([phone.deviceId])
    expect(registry.getDevice(desktop.deviceId)).toBeNull()
    expect(registry.validateToken(desktop.token)).toBeNull()
  })
})
