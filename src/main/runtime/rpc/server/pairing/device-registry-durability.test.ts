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

import { __resetSecureFileHardenedPathsForTests } from '../../../../../shared/secure-storage/secure-file'
import { DeviceRegistry } from './device-registry'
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
})
