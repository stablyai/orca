// File watching never runs in a WSL distro. A bridge project (a `\\wsl.localhost` folder or a drive
// mapped to one) gets no watcher, probe, 9P stat or wsl.exe, policy on or off. A distro's drive
// mount is watched through its Windows drive, with events in the requested spelling.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LocalWatcherInstallToken } from './filesystem-watcher-lifecycle-state'

type WatchCallback = (err: Error | null, events: { type: string; path: string }[]) => void
const fake = vi.hoisted(() => ({
  stat: vi.fn(async () => ({ isDirectory: () => true })),
  spawnProcess: vi.fn(),
  subscribe: vi.fn(async (_dir: string, _callback: WatchCallback) => ({
    unsubscribe: async () => {}
  })),
  blockedWslDistroForPath: vi.fn(async (path: string) =>
    path.startsWith('W:\\') ? { distro: 'Ubuntu', state: 'stopped' as const } : null
  )
}))

vi.mock('electron', () => ({ ipcMain: { handle: vi.fn() } }))
vi.mock('node:fs/promises', () => ({ stat: fake.stat }))
vi.mock('@orca/process-host', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  spawnProcess: fake.spawnProcess
}))
vi.mock('../watcher-process/parcel-watcher-process', () => ({
  setSharedWatcherDeliveryStallListener: vi.fn(),
  subscribeViaWatcherProcess: fake.subscribe
}))
vi.mock('../../../wsl/filesystem/wsl-unc-access-gate', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  blockedWslDistroForPath: fake.blockedWslDistroForPath
}))

const { installLocalWatcher } = await import('./filesystem-watcher-local-install')
const { watcherLifecycleState } = await import('./filesystem-watcher-lifecycle-state')
const { noteWslBridgeOffline, resetWslBridgeOfflineForTests, setWslBridgeOfflineProjectRoots } =
  await import('../../../wsl/host-lifecycle/wsl-bridge-offline')
const { lastKnownWslMappedDrives } =
  await import('../../../wsl/filesystem/wsl-mapped-drive-last-known-read')

const BRIDGE_ROOT = '\\\\wsl.localhost\\Ubuntu\\home\\me\\repo'
const DRIVE_MOUNT_ROOT = '\\\\wsl.localhost\\Ubuntu\\mnt\\c\\src\\proj'
const MAPPED_ROOT = 'W:\\repo'
const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
const sender = {
  id: 1,
  isDestroyed: () => false,
  send: vi.fn(),
  on: vi.fn(),
  once: vi.fn(),
  removeListener: vi.fn()
}
const token = (): LocalWatcherInstallToken => ({
  cancelled: false,
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the install reads only these sender methods.
  listeners: new Map([[1, sender as unknown as Electron.WebContents]]),
  abortController: new AbortController()
})
let keyId = 0
const key = (root: string): string => `${root}#${++keyId}`

beforeEach(() => {
  Object.defineProperty(process, 'platform', { value: 'win32' })
  setWslBridgeOfflineProjectRoots(() => [BRIDGE_ROOT])
  vi.clearAllMocks()
})

afterEach(() => {
  Object.defineProperty(process, 'platform', platform)
  resetWslBridgeOfflineForTests()
  lastKnownWslMappedDrives.clear()
  watcherLifecycleState.watchedRoots.clear()
})

function expectNothingTouched(scheduleRetry: ReturnType<typeof vi.fn>): void {
  expect(fake.blockedWslDistroForPath).not.toHaveBeenCalled()
  expect(fake.stat).not.toHaveBeenCalled()
  expect(fake.subscribe).not.toHaveBeenCalled()
  expect(fake.spawnProcess).not.toHaveBeenCalled()
  expect(scheduleRetry).not.toHaveBeenCalled()
}

describe('watching a bridge project', () => {
  it.each([false, true])(
    'policy %s: no watcher, probe, 9P stat or wsl.exe, and no retry',
    async (offline) => {
      noteWslBridgeOffline(offline)
      const scheduleRetry = vi.fn()
      const rootKey = key(BRIDGE_ROOT)
      expect(
        await installLocalWatcher(rootKey, BRIDGE_ROOT, BRIDGE_ROOT, token(), scheduleRetry)
      ).toBe('unavailable')
      expectNothingTouched(scheduleRetry)
    }
  )

  it('treats a drive letter mapped into a distro home the same way', async () => {
    lastKnownWslMappedDrives.set('W', { share: '\\\\wsl.localhost\\Ubuntu\\home\\me', at: 1 })
    const scheduleRetry = vi.fn()
    expect(
      await installLocalWatcher(key(MAPPED_ROOT), MAPPED_ROOT, MAPPED_ROOT, token(), scheduleRetry)
    ).toBe('unavailable')
    expectNothingTouched(scheduleRetry)
  })
})

describe("watching a distro's drive mount", () => {
  it('watches the Windows drive and reports events in the requested spelling', async () => {
    const rootKey = key(DRIVE_MOUNT_ROOT)
    expect(
      await installLocalWatcher(rootKey, DRIVE_MOUNT_ROOT, DRIVE_MOUNT_ROOT, token(), vi.fn())
    ).toBe('installed')
    expect(fake.stat).toHaveBeenCalledWith('C:\\src\\proj')
    expect(fake.subscribe).toHaveBeenCalledWith(
      'C:\\src\\proj',
      expect.any(Function),
      expect.anything(),
      expect.anything()
    )
    expect(fake.spawnProcess).not.toHaveBeenCalled()

    const callback = fake.subscribe.mock.calls[0]![1]
    callback(null, [{ type: 'update', path: 'C:\\src\\proj\\a.ts' }])
    const root = watcherLifecycleState.watchedRoots.get(rootKey)!
    expect(root.rootPath).toBe(DRIVE_MOUNT_ROOT)
    expect(root.batch.events).toEqual([{ type: 'update', path: `${DRIVE_MOUNT_ROOT}\\a.ts` }])
  })

  it('leaves a drive-mount project the policy took offline unwatched', async () => {
    setWslBridgeOfflineProjectRoots(() => [DRIVE_MOUNT_ROOT])
    noteWslBridgeOffline(true)
    const scheduleRetry = vi.fn()
    expect(
      await installLocalWatcher(
        key(DRIVE_MOUNT_ROOT),
        DRIVE_MOUNT_ROOT,
        DRIVE_MOUNT_ROOT,
        token(),
        scheduleRetry
      )
    ).toBe('unavailable')
    expectNothingTouched(scheduleRetry)
  })

  it('watches an uppercase drive mount through its drive too', async () => {
    const upper = '\\\\wsl.localhost\\Ubuntu\\mnt\\C\\src\\proj'
    expect(await installLocalWatcher(key(upper), upper, upper, token(), vi.fn())).toBe('installed')
    expect(fake.subscribe.mock.calls[0]![0]).toBe('C:\\src\\proj')
    expect(fake.spawnProcess).not.toHaveBeenCalled()
  })

  it('still waits on a stopped distro behind a drive mapped to its drive mount', async () => {
    lastKnownWslMappedDrives.set('W', { share: '\\\\wsl.localhost\\Ubuntu\\mnt\\d', at: 1 })
    const scheduleRetry = vi.fn()
    expect(
      await installLocalWatcher(key(MAPPED_ROOT), MAPPED_ROOT, MAPPED_ROOT, token(), scheduleRetry)
    ).toBe('capacity')
    expect(scheduleRetry).toHaveBeenCalledOnce()
    expect(fake.stat).not.toHaveBeenCalled()
    expect(fake.subscribe).not.toHaveBeenCalled()
  })
})
