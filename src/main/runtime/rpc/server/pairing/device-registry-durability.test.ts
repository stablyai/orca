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
        actual: typeof nodeFs.renameSync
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

const fsMocks: FsMocks = vi.hoisted(() => ({ fsyncSync: null, renameSync: null, openAsync: null }))

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof nodeFs>()
  return {
    ...actual,
    fsyncSync: (fd: number) =>
      fsMocks.fsyncSync ? fsMocks.fsyncSync(fd, actual.fsyncSync) : actual.fsyncSync(fd),
    renameSync: (from: nodeFs.PathLike, to: nodeFs.PathLike) =>
      fsMocks.renameSync
        ? fsMocks.renameSync(from, to, actual.renameSync)
        : actual.renameSync(from, to)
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

const posixIt = process.platform === 'win32' ? it.skip : it
const errnoError = (code: string, message = code): NodeJS.ErrnoException =>
  Object.assign(new Error(message), { code })

function gateAsyncSync(
  match: (path: string) => boolean,
  openedFlags?: (string | number | undefined)[]
) {
  let resolveStarted!: () => void
  let resolveRelease!: () => void
  const started = new Promise<void>((r) => (resolveStarted = r))
  const release = new Promise<void>((r) => (resolveRelease = r))
  let armed = true
  fsMocks.openAsync = async (path, flags, mode, actualOpen) => {
    openedFlags?.push(flags)
    const handle = await actualOpen(path, flags, mode)
    if (armed && match(String(path))) {
      armed = false
      const originalSync = handle.sync.bind(handle)
      handle.sync = async () => {
        resolveStarted()
        await release
        return originalSync()
      }
    }
    return handle
  }
  return { started, release: resolveRelease }
}

describe('pairing durability and async sighting flush invariants', () => {
  const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform')
  let dir: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'orca-pairing-durability-'))
    __resetSecureFileHardenedPathsForTests()
    fsMocks.fsyncSync = fsMocks.renameSync = fsMocks.openAsync = null
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    fsMocks.fsyncSync = fsMocks.renameSync = fsMocks.openAsync = null
    if (originalPlatform) {
      Object.defineProperty(process, 'platform', originalPlatform)
    }
    __resetSecureFileHardenedPathsForTests()
    rmSync(dir, { recursive: true, force: true })
  })

  const registryPath = () => join(dir, DEVICE_REGISTRY_FILENAME)
  const readDiskIds = () => {
    const rows: { deviceId: string }[] = JSON.parse(readFileSync(registryPath(), 'utf8'))
    return rows.map((r) => r.deviceId)
  }

  it('degrades EINVAL/ENOTSUP only on pairing compatible writes and keeps strict callers failing', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    for (const code of ['EINVAL', 'ENOTSUP'] as const) {
      fsMocks.fsyncSync = () => {
        throw errnoError(code)
      }
      expect(() =>
        writeDurableSecureJsonFile(join(dir, `strict-${code}.json`), { ok: true })
      ).toThrow(code)
      expect(readdirSync(dir).filter((name) => name.includes(`strict-${code}`))).toEqual([])

      const subDir = mkdtempSync(join(dir, `compat-${code}-`))
      expect(loadOrCreateE2EEKeypair(subDir).publicKeyB64.length).toBeGreaterThan(0)
      const offer = new DeviceRegistry(subDir).addDevice('Phone', 'mobile')
      expect(new DeviceRegistry(subDir).getDevice(offer.deviceId)?.name).toBe('Phone')
    }
    expect(warnSpy).toHaveBeenCalled()
    fsMocks.fsyncSync = () => {
      throw errnoError('EINVAL')
    }
    expect(() => writeNewE2EEKeypair(dir, writeDurableSecureJsonFile)).toThrow('EINVAL')
  })

  it('retries a transient concurrent registry write and merges instead of throwing', () => {
    // An external writer lands between our snapshot and the CAS rename on the first six
    // attempts. Five unspaced attempts throw today; backoff plus a wider window must merge.
    const registry = new DeviceRegistry(dir)
    const first = registry.addDevice('First', 'mobile')
    const externalRow = {
      deviceId: 'external-row',
      name: 'External',
      scope: 'runtime',
      pairedAt: 1,
      lastSeenAt: 1
    }
    // The CAS publish check runs after staging, so rewriting the destination during
    // staging (fsync of the tmp file) lands an external write between snapshot and
    // publish. Each staged write fsyncs more than once (tmp + directory), so inject on
    // every staging fsync until well past the old five-attempt ceiling; the merge must
    // still land the external row once injection stops.
    // Inject a DISTINCT external row on the first eight staging fsyncs. Each staged write
    // fsyncs its tmp file once, so eight injections conflict the first eight publish
    // attempts - past the old five-attempt ceiling, inside the widened window.
    let stagedWrites = 0
    fsMocks.fsyncSync = () => {
      stagedWrites += 1
      if (stagedWrites <= 8) {
        const rows: unknown[] = JSON.parse(readFileSync(registryPath(), 'utf8'))
        const row = { ...externalRow, deviceId: `external-row-${stagedWrites}` }
        writeFileSync(registryPath(), JSON.stringify([...rows, row]))
      }
    }

    const added = registry.addDevice('Phone2', 'mobile')

    const diskIds = readDiskIds()
    expect(diskIds).toContain(first.deviceId)
    expect(diskIds).toContain(added.deviceId)
    expect(diskIds.filter((id) => id.startsWith('external-row'))).toHaveLength(8)
    expect(stagedWrites).toBeGreaterThan(8)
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

  posixIt('reconciles strict post-rename dir sync errors into memory once before throwing', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const registry = new DeviceRegistry(dir)
    const offer = registry.addDevice('Laptop', 'runtime')

    let fsyncCalls = 0
    fsMocks.fsyncSync = () => {
      if (++fsyncCalls === 2) {
        throw errnoError('EACCES', 'dir sync denied')
      }
    }
    const second = registry.addDevice('Phone', 'mobile')
    expect(readDiskIds()).toEqual([offer.deviceId, second.deviceId])
    expect(registry.getDevice(second.deviceId)).not.toBeNull()
    expect(warnSpy).toHaveBeenCalled()

    registry.updateLastSeen(offer.deviceId)
    fsyncCalls = 0
    fsMocks.fsyncSync = () => {
      if (++fsyncCalls === 2) {
        throw errnoError('EIO', 'dir io failed')
      }
    }
    expect(() =>
      registry.exchangePairingTicket(offer.deviceId, offer.token, 'replacement-token-0123456789')
    ).toThrow('dir io failed')
    expect(registry.getDevice(offer.deviceId)?.exchangeTokenHash).toBeDefined()
    expect(new DeviceRegistry(dir).getDevice(offer.deviceId)?.exchangeTokenHash).toBeDefined()
  })

  posixIt(
    'never revives an externally removed device adopted after rename before dir sync finishes',
    async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const registry = new DeviceRegistry(dir)
      const desktop = registry.addDevice('Desktop', 'runtime')
      const phone = registry.addDevice('Phone', 'mobile')
      registry.updateLastSeen(desktop.deviceId)
      registry.updateLastSeen(phone.deviceId)

      const dirGate = gateAsyncSync((p) => p === dir)
      registry.updateLastSeenDeferred(phone.deviceId, 'private')
      await vi.advanceTimersByTimeAsync(300)
      await dirGate.started

      const rows: { deviceId: string }[] = JSON.parse(readFileSync(registryPath(), 'utf8'))
      writeFileSync(
        registryPath(),
        JSON.stringify(rows.filter((r) => r.deviceId !== desktop.deviceId))
      )
      expect(registry.listDevices({ fresh: true }).map((d) => d.deviceId)).toEqual([phone.deviceId])

      dirGate.release()
      await vi.waitFor(() => expect(registry['inFlightLastSeenFlush']).toBeNull())
      expect(registry.getDevice(desktop.deviceId)).toBeNull()
      expect(readDiskIds()).toEqual([phone.deviceId])
    }
  )

  it('preserves newer sightings across an in-flight flush and drains dirty state on shutdown', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const registry = new DeviceRegistry(dir)
    const phone = registry.addDevice('iPhone', 'mobile')
    registry.updateLastSeen(phone.deviceId)

    const fileGate = gateAsyncSync((p) => p.endsWith('.tmp'))
    registry.updateLastSeenDeferred(phone.deviceId, 'private')
    await vi.advanceTimersByTimeAsync(300)
    await fileGate.started

    const laterTime = Date.now() + 5_000
    vi.spyOn(Date, 'now').mockReturnValue(laterTime)
    registry.updateLastSeenDeferred(phone.deviceId, 'tailnet')
    registry.flushPendingLastSeen()

    expect(new DeviceRegistry(dir).getDevice(phone.deviceId)?.lastSourceClass).toBe('tailnet')
    expect(new DeviceRegistry(dir).getDevice(phone.deviceId)?.lastSeenAt).toBe(laterTime)

    fileGate.release()
    await vi.waitFor(() => expect(registry['inFlightLastSeenFlush']).toBeNull())
    expect(new DeviceRegistry(dir).getDevice(phone.deviceId)?.lastSourceClass).toBe('tailnet')
    expect(new DeviceRegistry(dir).getDevice(phone.deviceId)?.lastSeenAt).toBe(laterTime)
  })

  it('spaces repeat lastSeenAt-only writes >=60s by publication time across intervals and during staging', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    let now = 1_700_000_000_000
    vi.spyOn(Date, 'now').mockImplementation(() => now)

    const registry = new DeviceRegistry(dir)
    const phone = registry.addDevice('Phone', 'mobile')
    registry.updateLastSeen(phone.deviceId)
    const t0 = registry.getDevice(phone.deviceId)!.lastSeenAt
    const diskLastSeen = () => new DeviceRegistry(dir).getDevice(phone.deviceId)?.lastSeenAt

    now = t0 + 1_000
    registry.updateLastSeenDeferred(phone.deviceId)
    expect(registry.getDevice(phone.deviceId)?.lastSeenAt).toBe(t0 + 1_000)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(registry['inFlightLastSeenFlush']).toBeNull()
    expect(diskLastSeen()).toBe(t0)

    now = t0 + 60_000
    await vi.advanceTimersByTimeAsync(58_000)
    await vi.waitFor(() => {
      expect(registry['inFlightLastSeenFlush']).toBeNull()
      expect(diskLastSeen()).toBe(t0 + 1_000)
    })

    // t=61s: reconnect 1s after publication must NOT flush at 61.25s (next due at t=120s).
    now = t0 + 61_000
    registry.updateLastSeenDeferred(phone.deviceId)
    now = t0 + 66_000
    await vi.advanceTimersByTimeAsync(5_000)
    expect(registry['inFlightLastSeenFlush']).toBeNull()
    expect(registry['pendingLastSeenFlushDueAt']).toBe(t0 + 120_000)
    expect(diskLastSeen()).toBe(t0 + 1_000)

    // Reconnect during staging at t=120s must be recomputed against the t=120s publication time.
    const fileGate = gateAsyncSync((p) => p.endsWith('.tmp'))
    now = t0 + 120_000
    await vi.advanceTimersByTimeAsync(54_000)
    await fileGate.started
    now = t0 + 120_500
    registry.updateLastSeenDeferred(phone.deviceId)
    fileGate.release()
    await vi.waitFor(() => {
      expect(registry['inFlightLastSeenFlush']).toBeNull()
      expect(diskLastSeen()).toBe(t0 + 61_000)
    })
    fsMocks.openAsync = null

    now = t0 + 122_000
    await vi.advanceTimersByTimeAsync(1_500)
    expect(registry['inFlightLastSeenFlush']).toBeNull()
    expect(registry['pendingLastSeenFlushDueAt']).toBe(t0 + 180_500)
    expect(diskLastSeen()).toBe(t0 + 61_000)

    now = t0 + 180_500
    await vi.advanceTimersByTimeAsync(58_500)
    await vi.waitFor(() => {
      expect(registry['inFlightLastSeenFlush']).toBeNull()
      expect(diskLastSeen()).toBe(t0 + 120_500)
    })

    now = t0 + 181_000
    registry.updateLastSeenDeferred(phone.deviceId)
    registry.flushPendingLastSeen()
    expect(diskLastSeen()).toBe(t0 + 181_000)
  })

  it('does not let urgency already persisted by a foreground save shorten later timestamp spacing', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    let now = 1_700_000_000_000
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    const registry = new DeviceRegistry(dir)
    const phone = registry.addDevice('Phone', 'mobile')
    registry.updateLastSeen(phone.deviceId, 'private')
    const diskPhone = () => new DeviceRegistry(dir).getDevice(phone.deviceId)

    now += 120_000
    const fileGate = gateAsyncSync((p) => p.endsWith('.tmp'))
    registry.updateLastSeenDeferred(phone.deviceId, 'private')
    await vi.advanceTimersByTimeAsync(60_000)
    await fileGate.started
    now += 1_000
    registry.updateLastSeenDeferred(phone.deviceId, 'loopback')
    now += 1_000
    registry.getOrCreatePendingDevice('Offer', 'mobile')
    const publishedAt = now
    expect(diskPhone()?.lastSourceClass).toBe('loopback')
    now += 1_000
    registry.updateLastSeenDeferred(phone.deviceId, 'loopback')
    fileGate.release()
    await vi.waitFor(() => expect(registry['inFlightLastSeenFlush']).toBeNull())
    fsMocks.openAsync = null
    expect(registry['pendingLastSeenFlushDueAt']).toBe(publishedAt + 60_000)

    // Metadata arriving after that save still writes promptly.
    registry.updateLastSeenDeferred(phone.deviceId, 'private')
    expect(registry['pendingLastSeenFlushDueAt']).toBe(now + 250)
    await vi.advanceTimersByTimeAsync(300)
    await vi.waitFor(() => expect(diskPhone()?.lastSourceClass).toBe('private'))
  })

  it('keeps offer creation and first sighting inline on Windows and moves repeat sightings off-thread', async () => {
    Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
    let syncFsyncCount = 0
    fsMocks.fsyncSync = () => {
      syncFsyncCount++
    }
    const registry = new DeviceRegistry(dir)
    const phone = registry.getOrCreatePendingDevice('Phone', 'mobile')
    const afterOffer = syncFsyncCount
    expect(afterOffer).toBeGreaterThan(0)
    registry.updateLastSeen(phone.deviceId)
    const afterFirstSighting = syncFsyncCount
    expect(afterFirstSighting).toBeGreaterThan(afterOffer)

    const openedFlags: (string | number | undefined)[] = []
    const syncGate = gateAsyncSync((p) => p.endsWith('.tmp'), openedFlags)
    let renameAttempts = 0
    fsMocks.renameSync = (from, to, actualRename) => {
      if (++renameAttempts === 1) {
        throw errnoError('EBUSY', 'transient antivirus lock')
      }
      actualRename(from, to)
    }
    registry.updateLastSeenDeferred(phone.deviceId, 'private')
    await syncGate.started
    let heartbeatRan = false
    await new Promise<void>((r) =>
      setImmediate(() => {
        heartbeatRan = true
        r()
      })
    )
    expect(heartbeatRan).toBe(true)
    expect(openedFlags).toContain('r+')

    syncGate.release()
    await vi.waitFor(() => {
      expect(renameAttempts).toBe(2)
      expect(new DeviceRegistry(dir).getDevice(phone.deviceId)?.lastSourceClass).toBe('private')
    })
    expect(syncFsyncCount).toBe(afterFirstSighting)
  })
})
