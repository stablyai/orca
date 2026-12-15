import type * as nodeFs from 'node:fs'
import type * as nodeFsPromises from 'node:fs/promises'
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type FsMocks = {
  fsyncSync: ((fd: number, actual: (fd: number) => void) => void) | null
  renameSync:
    | ((
        oldPath: nodeFs.PathLike,
        newPath: nodeFs.PathLike,
        actual: (oldPath: nodeFs.PathLike, newPath: nodeFs.PathLike) => void
      ) => void)
    | null
  openAsync:
    | ((
        path: nodeFs.PathLike,
        flags: string | number | undefined,
        mode: nodeFs.Mode | undefined,
        actual: typeof nodeFsPromises.open
      ) => Promise<nodeFsPromises.FileHandle>)
    | null
}

const fsMocks: FsMocks = vi.hoisted(() => ({
  fsyncSync: null,
  renameSync: null,
  openAsync: null
}))

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof nodeFs>()
  return {
    ...actual,
    fsyncSync: (fd: number) =>
      fsMocks.fsyncSync ? fsMocks.fsyncSync(fd, actual.fsyncSync) : actual.fsyncSync(fd),
    renameSync: (oldPath: nodeFs.PathLike, newPath: nodeFs.PathLike) =>
      fsMocks.renameSync
        ? fsMocks.renameSync(oldPath, newPath, actual.renameSync)
        : actual.renameSync(oldPath, newPath)
  }
})

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof nodeFsPromises>()
  return {
    ...actual,
    open: (path: nodeFs.PathLike, flags?: string | number, mode?: nodeFs.Mode) =>
      fsMocks.openAsync
        ? fsMocks.openAsync(path, flags, mode, actual.open)
        : actual.open(path, flags, mode)
  }
})

import {
  __resetSecureFileHardenedPathsForTests,
  writeDurableSecureJsonFile
} from '../../../../../shared/secure-storage/secure-file'
import { DeviceRegistry } from './device-registry'
import { loadOrCreateE2EEKeypair, writeNewE2EEKeypair } from './e2ee-keypair'
import { DEVICE_REGISTRY_FILENAME } from './mobile-pairing-files'

function errnoError(code: string, message = code): NodeJS.ErrnoException {
  return Object.assign(new Error(message), { code })
}

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const posixIt = process.platform === 'win32' ? it.skip : it

describe('pairing durability and async sighting flush invariants', () => {
  const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform')
  let dir: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'orca-pairing-durability-'))
    __resetSecureFileHardenedPathsForTests()
    fsMocks.fsyncSync = null
    fsMocks.renameSync = null
    fsMocks.openAsync = null
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    fsMocks.fsyncSync = null
    fsMocks.renameSync = null
    fsMocks.openAsync = null
    if (originalPlatform) {
      Object.defineProperty(process, 'platform', originalPlatform)
    }
    __resetSecureFileHardenedPathsForTests()
    rmSync(dir, { recursive: true, force: true })
  })

  function registryPath(): string {
    return join(dir, DEVICE_REGISTRY_FILENAME)
  }

  function readDiskIds(): string[] {
    const rows: { deviceId: string }[] = JSON.parse(readFileSync(registryPath(), 'utf8'))
    return rows.map((row) => row.deviceId)
  }

  it('degrades EINVAL/ENOTSUP only on pairing compatible writes and keeps strict callers failing', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    for (const code of ['EINVAL', 'ENOTSUP'] as const) {
      fsMocks.fsyncSync = () => {
        throw errnoError(code)
      }

      // Strict caller (e.g. move intent, host identity, security transitions) must still throw.
      const strictPath = join(dir, `strict-${code}.json`)
      expect(() => writeDurableSecureJsonFile(strictPath, { ok: true })).toThrow(code)
      expect(readdirSync(dir).filter((name) => name.includes(`strict-${code}`))).toEqual([])

      // Pairing default keypair and ordinary registry writes degrade on unsupported sync.
      const subDir = mkdtempSync(join(dir, `compat-${code}-`))
      const keypair = loadOrCreateE2EEKeypair(subDir)
      expect(keypair.publicKeyB64.length).toBeGreaterThan(0)
      const registry = new DeviceRegistry(subDir)
      const offer = registry.addDevice('Phone', 'mobile')
      expect(new DeviceRegistry(subDir).getDevice(offer.deviceId)?.name).toBe('Phone')
    }
    expect(warnSpy).toHaveBeenCalled()

    // Injected strict keypair writer stays strict.
    fsMocks.fsyncSync = () => {
      throw errnoError('EINVAL')
    }
    expect(() => writeNewE2EEKeypair(dir, writeDurableSecureJsonFile)).toThrow('EINVAL')
  })

  it('propagates real pre-rename I/O errors without corrupting disk or leaving temp files', () => {
    const registry = new DeviceRegistry(dir)
    const first = registry.addDevice('First', 'mobile')
    const beforeBytes = readFileSync(registryPath(), 'utf8')

    fsMocks.fsyncSync = () => {
      throw errnoError('EIO', 'disk io error')
    }
    expect(() => registry.addDevice('Second', 'mobile')).toThrow('disk io error')
    expect(readFileSync(registryPath(), 'utf8')).toBe(beforeBytes)
    expect(registry.listDevices().map((d) => d.deviceId)).toEqual([first.deviceId])
    expect(readdirSync(dir).filter((name) => name.endsWith('.tmp'))).toEqual([])
  })

  posixIt(
    'reconciles strict post-rename directory sync errors into memory once before throwing, while compatible writes diagnose only',
    () => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
      const registry = new DeviceRegistry(dir)
      const offer = registry.addDevice('Laptop', 'runtime')

      // Compatible ordinary write: post-rename dir EACCES is diagnosed, not thrown.
      let fsyncCalls = 0
      fsMocks.fsyncSync = () => {
        fsyncCalls++
        if (fsyncCalls === 2) {
          throw errnoError('EACCES', 'dir sync denied')
        }
      }
      const second = registry.addDevice('Phone', 'mobile')
      expect(readDiskIds()).toEqual([offer.deviceId, second.deviceId])
      expect(registry.getDevice(second.deviceId)).not.toBeNull()
      expect(warnSpy).toHaveBeenCalled()

      // Strict write (exchangePairingTicket): post-rename dir EIO reconciles memory AND throws.
      registry.updateLastSeen(offer.deviceId)
      fsyncCalls = 0
      fsMocks.fsyncSync = () => {
        fsyncCalls++
        if (fsyncCalls === 2) {
          throw errnoError('EIO', 'dir io failed')
        }
      }
      expect(() =>
        registry.exchangePairingTicket(offer.deviceId, offer.token, 'replacement-token-0123456789')
      ).toThrow('dir io failed')
      // Memory matches the published file even though the strict caller received the durability error.
      expect(registry.getDevice(offer.deviceId)?.exchangeTokenHash).toBeDefined()
      expect(new DeviceRegistry(dir).getDevice(offer.deviceId)?.exchangeTokenHash).toBeDefined()
    }
  )

  posixIt(
    'never revives an externally removed device adopted after rename and before directory sync finishes',
    async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const registry = new DeviceRegistry(dir)
      const desktop = registry.addDevice('Desktop', 'runtime')
      const phone = registry.addDevice('Phone', 'mobile')
      registry.updateLastSeen(desktop.deviceId)
      registry.updateLastSeen(phone.deviceId)

      const dirSyncStarted = deferred()
      const releaseDirSync = deferred()
      fsMocks.openAsync = async (path, flags, mode, actualOpen) => {
        const handle = await actualOpen(path, flags, mode)
        if (String(path) === dir) {
          const originalSync = handle.sync.bind(handle)
          handle.sync = async () => {
            dirSyncStarted.resolve()
            await releaseDirSync.promise
            return originalSync()
          }
        }
        return handle
      }

      // Trigger an async flush via metadata change (immediate 250ms timer).
      registry.updateLastSeenDeferred(phone.deviceId, 'private')
      await vi.advanceTimersByTimeAsync(300)
      await dirSyncStarted.promise

      // File has been renamed and onPublished ran; directory sync is still pending.
      // An admin removes `desktop` on disk and the host adopts the removal.
      const rows: { deviceId: string }[] = JSON.parse(readFileSync(registryPath(), 'utf8'))
      writeFileSync(
        registryPath(),
        JSON.stringify(rows.filter((row) => row.deviceId !== desktop.deviceId))
      )
      expect(registry.listDevices({ fresh: true }).map((d) => d.deviceId)).toEqual([phone.deviceId])

      // Directory sync finishes; the completed flush must NOT put `desktop` back in memory.
      releaseDirSync.resolve()
      await vi.waitFor(() => {
        expect(registry['inFlightLastSeenFlush']).toBeNull()
      })

      expect(registry.getDevice(desktop.deviceId)).toBeNull()
      expect(readDiskIds()).toEqual([phone.deviceId])
    }
  )

  it('preserves newer sightings and queued labels across an in-flight flush and drains dirty state on shutdown', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const registry = new DeviceRegistry(dir)
    const phone = registry.addDevice('iPhone', 'mobile')
    registry.updateLastSeen(phone.deviceId)

    const fileSyncStarted = deferred()
    const releaseFileSync = deferred()
    fsMocks.openAsync = async (path, flags, mode, actualOpen) => {
      const handle = await actualOpen(path, flags, mode)
      if (String(path).endsWith('.tmp')) {
        const originalSync = handle.sync.bind(handle)
        handle.sync = async () => {
          fileSyncStarted.resolve()
          await releaseFileSync.promise
          return originalSync()
        }
      }
      return handle
    }

    registry.updateLastSeenDeferred(phone.deviceId, 'private')
    await vi.advanceTimersByTimeAsync(300)
    await fileSyncStarted.promise

    // While the async stage is unfinished, a newer sighting arrives and shutdown drains synchronously.
    const laterTime = Date.now() + 5_000
    vi.spyOn(Date, 'now').mockReturnValue(laterTime)
    registry.updateLastSeenDeferred(phone.deviceId, 'tailnet')
    registry.flushPendingLastSeen()

    // Disk immediately has the drained state; releasing the older stage must not overwrite it.
    expect(new DeviceRegistry(dir).getDevice(phone.deviceId)?.lastSourceClass).toBe('tailnet')
    expect(new DeviceRegistry(dir).getDevice(phone.deviceId)?.lastSeenAt).toBe(laterTime)

    releaseFileSync.resolve()
    await vi.waitFor(() => {
      expect(registry['inFlightLastSeenFlush']).toBeNull()
    })
    expect(new DeviceRegistry(dir).getDevice(phone.deviceId)?.lastSourceClass).toBe('tailnet')
    expect(new DeviceRegistry(dir).getDevice(phone.deviceId)?.lastSeenAt).toBe(laterTime)
  })

  it('spaces repeat lastSeenAt-only writes >=60s by publication time across intervals and during staging', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    let now = 1_700_000_000_000
    vi.spyOn(Date, 'now').mockImplementation(() => now)

    const registry = new DeviceRegistry(dir)
    const phone = registry.addDevice('Phone', 'mobile')
    // t=0: first sighting persisted inline.
    registry.updateLastSeen(phone.deviceId)
    const t0 = registry.getDevice(phone.deviceId)!.lastSeenAt

    // t=1s: repeat sighting updates memory immediately, disk is not rewritten at 250ms.
    now = t0 + 1_000
    registry.updateLastSeenDeferred(phone.deviceId)
    expect(registry.getDevice(phone.deviceId)?.lastSeenAt).toBe(t0 + 1_000)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(new DeviceRegistry(dir).getDevice(phone.deviceId)?.lastSeenAt).toBe(t0)

    // t=60s: first deferred flush publishes; publication time is t0 + 60s.
    now = t0 + 60_000
    await vi.advanceTimersByTimeAsync(58_000)
    await vi.waitFor(() => {
      expect(registry['inFlightLastSeenFlush']).toBeNull()
      expect(new DeviceRegistry(dir).getDevice(phone.deviceId)?.lastSeenAt).toBe(t0 + 1_000)
    })

    // t=61s: reconnect 1s after publication must NOT flush at 61.25s (next due at t=120s).
    now = t0 + 61_000
    registry.updateLastSeenDeferred(phone.deviceId)
    expect(registry.getDevice(phone.deviceId)?.lastSeenAt).toBe(t0 + 61_000)
    now = t0 + 66_000
    await vi.advanceTimersByTimeAsync(5_000)
    expect(new DeviceRegistry(dir).getDevice(phone.deviceId)?.lastSeenAt).toBe(t0 + 1_000)

    // Reconnect arriving DURING staging at t=120s must be recomputed against the t=120s publication time.
    const syncStarted = deferred()
    const releaseSync = deferred()
    fsMocks.openAsync = async (path, flags, mode, actualOpen) => {
      const handle = await actualOpen(path, flags, mode)
      if (String(path).endsWith('.tmp')) {
        const originalSync = handle.sync.bind(handle)
        handle.sync = async () => {
          syncStarted.resolve()
          await releaseSync.promise
          return originalSync()
        }
      }
      return handle
    }

    now = t0 + 120_000
    await vi.advanceTimersByTimeAsync(54_000)
    await syncStarted.promise

    // Sighting arrives while t=120s flush is staging.
    now = t0 + 120_500
    registry.updateLastSeenDeferred(phone.deviceId)
    releaseSync.resolve()
    await vi.waitFor(() => {
      expect(registry['inFlightLastSeenFlush']).toBeNull()
      expect(new DeviceRegistry(dir).getDevice(phone.deviceId)?.lastSeenAt).toBe(t0 + 61_000)
    })
    fsMocks.openAsync = null

    // Must NOT flush 250ms later; disk still holds t0 + 61_000 until shutdown drain.
    now = t0 + 122_000
    await vi.advanceTimersByTimeAsync(1_500)
    expect(new DeviceRegistry(dir).getDevice(phone.deviceId)?.lastSeenAt).toBe(t0 + 61_000)

    // Clean shutdown drains the throttled sighting synchronously.
    registry.flushPendingLastSeen()
    expect(new DeviceRegistry(dir).getDevice(phone.deviceId)?.lastSeenAt).toBe(t0 + 120_500)
  })

  it('awaits writable handle sync and async rename backoff off the serving thread on Windows for offers, rotation, removal, and repeat sightings', async () => {
    Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
    const registry = new DeviceRegistry(dir)

    // Install fsyncSync spy BEFORE offer creation, rotation, first sighting, and removal.
    let syncFsyncCount = 0
    fsMocks.fsyncSync = () => {
      syncFsyncCount++
    }

    const syncStarted = deferred()
    const releaseSync = deferred()
    let gateNextSync = true
    const openedFlags: (string | number | undefined)[] = []

    fsMocks.openAsync = async (path, flags, mode, actualOpen) => {
      openedFlags.push(flags)
      const handle = await actualOpen(path, flags, mode)
      const originalSync = handle.sync.bind(handle)
      handle.sync = async () => {
        if (gateNextSync) {
          gateNextSync = false
          syncStarted.resolve()
          await releaseSync.promise
        }
        return originalSync()
      }
      return handle
    }

    let renameAttempts = 0
    fsMocks.renameSync = (from, to, actualRename) => {
      renameAttempts++
      if (renameAttempts === 1) {
        throw errnoError('EBUSY', 'transient antivirus lock')
      }
      actualRename(from, to)
    }

    // Async offer creation runs off-thread with zero fsyncSync and keeps event loop responsive.
    const offerPromise = registry.getOrCreatePendingDeviceAsync('Phone', 'mobile')
    await syncStarted.promise
    let heartbeatRan = false
    await new Promise<void>((resolve) =>
      setImmediate(() => {
        heartbeatRan = true
        resolve()
      })
    )
    expect(heartbeatRan).toBe(true)
    expect(syncFsyncCount).toBe(0)
    expect(openedFlags).toContain('r+')

    releaseSync.resolve()
    const offer = await offerPromise
    expect(renameAttempts).toBe(2)
    expect(syncFsyncCount).toBe(0)

    // Async rotation also uses zero fsyncSync.
    const rotated = await registry.rotatePendingDeviceAsync('Phone 2', 'mobile')
    expect(rotated.deviceId).not.toBe(offer.deviceId)
    expect(syncFsyncCount).toBe(0)

    // First sighting stays inline sync (1 fsyncSync call on Windows, no dir sync).
    registry.updateLastSeen(rotated.deviceId)
    expect(syncFsyncCount).toBe(1)

    // Repeat sighting (metadata change) and async removal both use zero additional fsyncSync.
    registry.updateLastSeenDeferred(rotated.deviceId, 'private')
    await vi.waitFor(() => {
      expect(new DeviceRegistry(dir).getDevice(rotated.deviceId)?.lastSourceClass).toBe('private')
    })
    expect(syncFsyncCount).toBe(1)

    expect(await registry.removeDeviceAsync(rotated.deviceId)).toBe(true)
    expect(syncFsyncCount).toBe(1)
    expect(new DeviceRegistry(dir).getDevice(rotated.deviceId)).toBeNull()
  })
})
