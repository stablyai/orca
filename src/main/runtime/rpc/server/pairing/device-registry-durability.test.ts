import { mkdtempSync, readdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { removeTreeSync } from '../../../../../shared/file-write/windows-transient-lock-removal'
import * as windowsRetry from '../../../../../shared/file-write/windows-retry-file-operations'
import * as secureFile from '../../../../../shared/secure-storage/secure-file'
import { DeviceRegistry } from './device-registry'
import { loadOrCreateE2EEKeypair } from './e2ee-keypair'
import { DEVICE_REGISTRY_FILENAME } from './mobile-pairing-files'

let dir: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'orca-device-registry-durability-'))
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  removeTreeSync(dir)
})

function readPersistedRows(): {
  deviceId: string
  lastSeenAt: number
  ticketFirstSeenAt?: number
}[] {
  return JSON.parse(readFileSync(join(dir, DEVICE_REGISTRY_FILENAME), 'utf-8'))
}

function leftoverTempFiles(): string[] {
  return readdirSync(dir).filter((name) => name.endsWith('.tmp'))
}

describe('device registry and host keypair write durability', () => {
  it('writes every registry replacement and initial host keypair through durable secure writes', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const durableSpy = vi.spyOn(secureFile, 'writeDurableSecureJsonFile')
    const nonDurableSpy = vi.spyOn(secureFile, 'writeSecureJsonFile')

    loadOrCreateE2EEKeypair(dir)
    const registry = new DeviceRegistry(dir)
    const desktop = registry.addDevice('Desktop', 'runtime')
    registry.updateLastSeenDeferred(desktop.deviceId)
    registry.updateLastSeenDeferred(desktop.deviceId)
    await vi.advanceTimersByTimeAsync(250)
    const rotated = registry.rotatePendingDevice('Phone Offer', 'mobile')
    expect(registry.removeDevice(rotated.deviceId)).toBe(true)

    // 1 keypair + 1 add + 1 first sighting + 1 coalesced sighting flush + 1 rotate + 1 remove.
    expect(durableSpy).toHaveBeenCalledTimes(6)
    expect(nonDurableSpy).not.toHaveBeenCalled()
  })

  it('preserves complete JSON and committed state when writes fail before or after rename', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const registry = new DeviceRegistry(dir)
    const committed = registry.addDevice('Committed Desktop', 'runtime')
    registry.updateLastSeen(committed.deviceId)
    const revoked = registry.addDevice('Revoked Desktop', 'runtime')
    registry.updateLastSeen(revoked.deviceId)
    expect(registry.removeDevice(revoked.deviceId)).toBe(true)

    const pending = registry.addDevice('Pending Phone', 'mobile')
    const beforeFirstPairing = readPersistedRows()

    // Interrupt first pairing before rename: old JSON stays intact and staged temp file is removed.
    const realRename = windowsRetry.renameFileWithWindowsRetry
    vi.spyOn(windowsRetry, 'renameFileWithWindowsRetry').mockImplementationOnce(() => {
      throw new Error('simulated pre-rename failure')
    })
    expect(() => registry.updateLastSeenDeferred(pending.deviceId)).toThrow(
      'simulated pre-rename failure'
    )
    expect(leftoverTempFiles()).toEqual([])
    expect(readPersistedRows()).toEqual(beforeFirstPairing)
    const reopenedAfterPreRename = new DeviceRegistry(dir)
    expect(reopenedAfterPreRename.validateToken(committed.token)?.deviceId).toBe(committed.deviceId)
    expect(reopenedAfterPreRename.validateToken(revoked.token)).toBeNull()

    // Interrupt retry after rename: new JSON is complete on disk with committed rows and no revoked row.
    vi.spyOn(windowsRetry, 'renameFileWithWindowsRetry').mockImplementationOnce(
      (src, dest, shouldPublish) => {
        const published = realRename(src, dest, shouldPublish)
        expect(published).toBe(true)
        throw new Error('simulated post-rename failure')
      }
    )
    expect(() => registry.updateLastSeenDeferred(pending.deviceId)).toThrow(
      'simulated post-rename failure'
    )
    expect(leftoverTempFiles()).toEqual([])
    const reopenedAfterPostRename = new DeviceRegistry(dir)
    expect(reopenedAfterPostRename.getDevice(pending.deviceId)?.lastSeenAt).toBeGreaterThan(0)
    expect(reopenedAfterPostRename.validateToken(committed.token)?.deviceId).toBe(
      committed.deviceId
    )
    expect(reopenedAfterPostRename.validateToken(revoked.token)).toBeNull()

    // Complete acknowledgement on retry once disk recovers.
    expect(registry.updateLastSeenDeferred(pending.deviceId)?.deviceId).toBe(pending.deviceId)

    // Interrupt a deferred sighting flush before rename: committed pairings survive intact.
    registry.updateLastSeenDeferred(committed.deviceId)
    vi.spyOn(windowsRetry, 'renameFileWithWindowsRetry').mockImplementationOnce(() => {
      throw new Error('simulated deferred pre-rename failure')
    })
    await vi.advanceTimersByTimeAsync(250)
    expect(leftoverTempFiles()).toEqual([])
    const reopenedAfterDeferred = new DeviceRegistry(dir)
    expect(reopenedAfterDeferred.getDevice(committed.deviceId)?.lastSeenAt).toBeGreaterThan(0)
    expect(reopenedAfterDeferred.getDevice(pending.deviceId)?.lastSeenAt).toBeGreaterThan(0)
    expect(reopenedAfterDeferred.validateToken(revoked.token)).toBeNull()

    // Interrupt offer rotation before rename, then after rename.
    const staleOffer = registry.addDevice('Old Offer', 'mobile')
    vi.spyOn(windowsRetry, 'renameFileWithWindowsRetry').mockImplementationOnce(() => {
      throw new Error('simulated rotation pre-rename failure')
    })
    expect(() => registry.rotatePendingDevice('New Offer', 'mobile')).toThrow(
      'simulated rotation pre-rename failure'
    )
    expect(leftoverTempFiles()).toEqual([])
    const reopenedAfterFailedRotation = new DeviceRegistry(dir)
    expect(reopenedAfterFailedRotation.getDevice(staleOffer.deviceId)).not.toBeNull()
    expect(reopenedAfterFailedRotation.validateToken(revoked.token)).toBeNull()

    vi.spyOn(windowsRetry, 'renameFileWithWindowsRetry').mockImplementationOnce(
      (src, dest, shouldPublish) => {
        const published = realRename(src, dest, shouldPublish)
        expect(published).toBe(true)
        throw new Error('simulated rotation post-rename failure')
      }
    )
    expect(() => registry.rotatePendingDevice('Final Offer', 'mobile')).toThrow(
      'simulated rotation post-rename failure'
    )
    expect(leftoverTempFiles()).toEqual([])
    const reopenedAfterRotated = new DeviceRegistry(dir)
    expect(reopenedAfterRotated.getDevice(staleOffer.deviceId)).toBeNull()
    expect(reopenedAfterRotated.listDevices().some((device) => device.name === 'Final Offer')).toBe(
      true
    )
    expect(reopenedAfterRotated.validateToken(committed.token)?.deviceId).toBe(committed.deviceId)
    expect(reopenedAfterRotated.validateToken(revoked.token)).toBeNull()
  })

  it('requires a successful inline save before acknowledging a retried first pairing while preserving first-seen time', () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    vi.setSystemTime(new Date('2026-12-14T10:00:00.000Z'))

    const registry = new DeviceRegistry(dir)
    const offer = registry.addDevice('Ticket Desktop', 'runtime')
    const firstSeenAt = Date.now()

    // Inject two consecutive durable write failures: neither attempt may acknowledge via the deferred path.
    const durableSpy = vi
      .spyOn(secureFile, 'writeDurableSecureJsonFile')
      .mockImplementationOnce(() => {
        throw new Error('sync failed 1')
      })
      .mockImplementationOnce(() => {
        throw new Error('sync failed 2')
      })

    expect(() => registry.updateLastSeenDeferred(offer.deviceId)).toThrow('sync failed 1')
    expect(readPersistedRows().find((r) => r.deviceId === offer.deviceId)?.lastSeenAt).toBe(0)

    vi.advanceTimersByTime(5_000)
    expect(() => registry.updateLastSeenDeferred(offer.deviceId)).toThrow('sync failed 2')
    expect(readPersistedRows().find((r) => r.deviceId === offer.deviceId)?.lastSeenAt).toBe(0)

    // Third attempt succeeds inline: persists durably, acknowledges once, and preserves original ticketFirstSeenAt.
    vi.advanceTimersByTime(5_000)
    const retrySucceededAt = Date.now()
    const paired = registry.updateLastSeenDeferred(offer.deviceId)
    expect(paired?.deviceId).toBe(offer.deviceId)
    expect(durableSpy).toHaveBeenCalledTimes(3)

    const reopened = new DeviceRegistry(dir)
    const persisted = reopened.getDevice(offer.deviceId)
    expect(persisted?.lastSeenAt).toBe(retrySucceededAt)
    expect(persisted?.ticketFirstSeenAt).toBe(firstSeenAt)

    // Subsequent sightings after confirmed first pairing use the deferred path and do not re-acknowledge.
    durableSpy.mockClear()
    expect(registry.updateLastSeenDeferred(offer.deviceId)).toBeNull()
    expect(durableSpy).not.toHaveBeenCalled()
  })

  it('keeps reconnect bursts coalesced into a single durable flush per 250 ms window', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const registry = new DeviceRegistry(dir)
    const devices = Array.from({ length: 10 }, (_, index) => {
      const entry = registry.addDevice(`Desktop ${index}`, 'runtime')
      registry.updateLastSeen(entry.deviceId)
      return entry
    })

    const durableSpy = vi.spyOn(secureFile, 'writeDurableSecureJsonFile')
    for (const device of devices) {
      registry.updateLastSeenDeferred(device.deviceId)
      registry.updateLastSeenDeferred(device.deviceId)
    }
    expect(durableSpy).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(250)
    expect(durableSpy).toHaveBeenCalledTimes(1)
  })
})
