// An admin's device removal on the host (or the pairing CLI's add) lands in the file while orcad
// runs; a later save from orcad's memory must never resurrect a removed device.
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { removeTreeSync } from '../../../../../shared/file-write/windows-transient-lock-removal'
import { DeviceRegistry } from './device-registry'
import { DeviceRevocation } from './device-revocation-plan'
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
  it('announces an external runtime grant when a fresh list adopts it', () => {
    const registry = new DeviceRegistry(dir)
    const notify = vi.fn()
    registry.setOnPairedDevicesChanged(notify)
    new DeviceRegistry(dir).addDevice('Remote Orca', 'runtime')

    expect(registry.listDevices({ fresh: true }).map(({ name }) => name)).toEqual(['Remote Orca'])
    expect(notify).toHaveBeenCalled()
  })

  it('cannot renew a retired Relay offer by saving an older never-expiring copy', () => {
    const registry = new DeviceRegistry(dir)
    const phone = registry.addDevice('Phone', 'mobile', 'relay')
    registry.setRelayBinding(phone.deviceId, {
      relayDeviceId: phone.deviceId,
      relayHostId: 'host',
      ownerIdentityKey: 'owner'
    })
    new DeviceRegistry(dir).retirePendingMobileOffers({ deviceId: phone.deviceId })
    registry.addDevice('Desktop', 'runtime')
    expect(new DeviceRegistry(dir).validateToken(phone.token)).toBeNull()
    expect(registry.getPendingDevice('mobile')).toBeNull()
  })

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

  // Refusing this left the device paired until some unrelated save set the file aside.
  it('revokes a device when the registry file needs quarantine', () => {
    const { desktop, phone } = pairedRegistry()
    const path = join(dir, DEVICE_REGISTRY_FILENAME)
    const rows: unknown[] = JSON.parse(readFileSync(path, 'utf8'))
    writeFileSync(path, JSON.stringify([...rows, { deviceId: 'unreadable-row', bogus: true }]))
    const registry = new DeviceRegistry(dir)
    const target = registry.getDevice(desktop.deviceId)
    if (!target) {
      throw new Error('expected the desktop row')
    }

    expect(registry.revokeDevices(new DeviceRevocation([target], () => true))).toBe(true)

    const reloaded = new DeviceRegistry(dir)
    expect(reloaded.validateToken(desktop.token)).toBeNull()
    expect(reloaded.validateToken(phone.token)?.deviceId).toBe(phone.deviceId)
    const copies = readdirSync(dir).filter((name) => name.includes('.corrupt-'))
    expect(copies).toHaveLength(1)
    expect(readFileSync(join(dir, copies[0]!), 'utf8')).toContain('unreadable-row')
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

  // Review of #35483: a parent must never be handed the token of a child the file had dropped.
  it.each([
    ['unchanged', 'Pixel'],
    ['renamed', 'Pixel 9']
  ])('mints a fresh delegated child for one removed on disk (%s)', (_case, name) => {
    const { registry, desktop } = pairedRegistry()
    const [child] = registry.upsertDelegatedMobileDevices(desktop, [
      { phoneKey: 'phone-1', name: 'Pixel' }
    ])
    if (!child) {
      throw new Error('expected a delegated child')
    }

    removeOnDisk(child.deviceId)
    const returned = registry.upsertDelegatedMobileDevices(desktop, [{ phoneKey: 'phone-1', name }])

    expect(returned).toHaveLength(1)
    expect(returned[0]?.deviceId).not.toBe(child.deviceId)
    expect(fileIds()).not.toContain(child.deviceId)
    expect(registry.validateToken(child.token)).toBeNull()
    expect(registry.validateToken(returned[0]?.token ?? '')?.name).toBe(name)
  })

  it('mints no delegated child for a parent removed on disk', () => {
    const { registry, desktop } = pairedRegistry()

    removeOnDisk(desktop.deviceId)
    const returned = registry.upsertDelegatedMobileDevices(desktop, [
      { phoneKey: 'phone-1', name: 'Pixel' }
    ])

    expect(returned).toEqual([])
    expect(fileIds()).not.toContain(desktop.deviceId)
    expect(registry.listDevices().filter((d) => d.parentDeviceId === desktop.deviceId)).toEqual([])
  })
})
