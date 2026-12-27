// File watching never runs in a WSL distro. A bridge project (a `\\wsl.localhost` folder or a drive
// mapped to one) gets no watcher, probe, 9P stat or wsl.exe, policy on or off. A distro's drive
// mount is watched through its Windows drive, with events in the requested spelling.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LocalWatcherInstallToken } from '../../../filesystem/local-watchers/filesystem-watcher-lifecycle-state'

type WatchCallback = (err: Error | null, events: { type: string; path: string }[]) => void
const fake = vi.hoisted(() => ({
  handle: vi.fn(),
  statWithoutArchiveLock: vi.fn(async (_path: string) => ({ isDirectory: () => true })),
  stat: vi.fn(async () => ({ isDirectory: () => true })),
  spawnProcess: vi.fn(),
  subscribe: vi.fn(async (_dir: string, _callback: WatchCallback) => ({
    unsubscribe: async () => {}
  })),
  blockedWslDistroForPath: vi.fn(async (path: string) =>
    path.startsWith('W:\\') ? { distro: 'Ubuntu', state: 'stopped' as const } : null
  )
}))

vi.mock('electron', () => ({ ipcMain: { handle: fake.handle } }))
vi.mock('../../../filesystem/asar-transparent-fs', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  statWithoutArchiveLock: fake.statWithoutArchiveLock
}))
vi.mock('node:fs/promises', () => ({ stat: fake.stat }))
vi.mock('@orca/process-host', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  spawnProcess: fake.spawnProcess
}))
vi.mock('../../../filesystem/watcher-process/parcel-watcher-process', () => ({
  setSharedWatcherDeliveryStallListener: vi.fn(),
  subscribeViaWatcherProcess: fake.subscribe
}))
vi.mock('../../../wsl/filesystem/wsl-unc-access-gate', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  blockedWslDistroForPath: fake.blockedWslDistroForPath
}))

const { installLocalWatcher } = await import('./filesystem-watcher-local-install')
const { registerFilesystemWatcherHandlers } = await import('./filesystem-watcher-handlers')
const { tryStatIsDirectory } = await import('./filesystem-watcher-directory-stat')
const { watcherLifecycleState } =
  await import('../../../filesystem/local-watchers/filesystem-watcher-lifecycle-state')
const { noteWslBridgeOffline, resetWslBridgeOfflineForTests, setWslBridgeOfflineProjectRoots } =
  await import('../../../wsl/host-lifecycle/wsl-bridge-offline')
const { installWslMappedDriveChecks } =
  await import('../../../wsl/filesystem/wsl-mapped-drive-gate-checks')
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

function expectNothingTouched(scheduleRetry?: ReturnType<typeof vi.fn>): void {
  expect(fake.blockedWslDistroForPath).not.toHaveBeenCalled()
  expect(fake.stat).not.toHaveBeenCalled()
  expect(fake.subscribe).not.toHaveBeenCalled()
  expect(fake.spawnProcess).not.toHaveBeenCalled()
  if (scheduleRetry) {
    expect(scheduleRetry).not.toHaveBeenCalled()
  }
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

describe('a drive letter saved as mapped into a distro, then mapped elsewhere', () => {
  const renderer = { ...sender, id: 3, send: vi.fn() }
  const watch = (root: string): Promise<unknown> => {
    registerFilesystemWatcherHandlers()
    const handler = fake.handle.mock.calls.find(([channel]) => channel === 'fs:watchWorktree')![1]
    return handler({ sender: renderer }, { worktreePath: root })
  }
  const noCheck = async (): Promise<void> => {}
  const installChecks = (reverify: () => Promise<void>): void =>
    installWslMappedDriveChecks({
      recheckInBackground: () => {},
      confirmWslLetter: noCheck,
      recheckWslLetterInBackground: () => {},
      reverify,
      refreshForUserAct: noCheck
    })

  beforeEach(() => {
    lastKnownWslMappedDrives.set('V', { share: '\\\\wsl.localhost\\Ubuntu\\home\\me', at: 1 })
  })
  afterEach(() => installChecks(noCheck))

  it('is watched once the mapping is read again', async () => {
    installChecks(async () => void lastKnownWslMappedDrives.delete('V'))
    await watch('V:\\old-answer')
    expect(fake.subscribe.mock.calls[0]?.[0]).toBe('V:\\old-answer')
  })

  it('recovers on the next subscribe after a refusal, and resumes in the window', async () => {
    installChecks(noCheck)
    expect(await watch('V:\\remapped')).toBe('unavailable')
    expectNothingTouched()
    expect(renderer.send).toHaveBeenLastCalledWith('fs:watchPaused', {
      worktreePath: 'V:\\remapped',
      paused: true
    })

    lastKnownWslMappedDrives.delete('V')
    await watch('V:\\remapped')
    expect(fake.subscribe.mock.calls[0]?.[0]).toBe('V:\\remapped')
    expect(renderer.send).toHaveBeenLastCalledWith('fs:watchPaused', {
      worktreePath: 'V:\\remapped',
      paused: false
    })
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

  it('leaves a drive-mount project the policy took offline unwatched until the bridge is back', async () => {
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
    ).toBe('capacity')
    expect(scheduleRetry).toHaveBeenCalledOnce()
    expectNothingTouched()
  })

  it('watches an uppercase drive mount through its drive too', async () => {
    const upper = '\\\\wsl.localhost\\Ubuntu\\mnt\\C\\src\\proj'
    expect(await installLocalWatcher(key(upper), upper, upper, token(), vi.fn())).toBe('installed')
    expect(fake.subscribe.mock.calls[0]![0]).toBe('C:\\src\\proj')
    expect(fake.spawnProcess).not.toHaveBeenCalled()
    const namespaced = '\\\\?\\UNC\\wsl.localhost\\Ubuntu\\mnt\\C\\src'
    expect(
      await installLocalWatcher(key(namespaced), namespaced, namespaced, token(), vi.fn())
    ).toBe('installed')
    expect(fake.subscribe.mock.calls[1]![0]).toBe('C:\\src')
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

describe('what the renderer hears for a root that gets no watcher', () => {
  it.each([
    [
      'a bridge project, policy off',
      '\\\\wsl.localhost\\Ubuntu\\home\\me\\off',
      false,
      'unavailable'
    ],
    ['a bridge project, policy on', '\\\\wsl.localhost\\Ubuntu\\home\\me\\on', true, 'unavailable'],
    [
      'an offline drive-mount project',
      '\\\\wsl.localhost\\Ubuntu\\mnt\\c\\offline',
      true,
      'deferred'
    ]
  ])('%s: watching is paused', async (_kind, root, offline, result) => {
    setWslBridgeOfflineProjectRoots(() => [root])
    noteWslBridgeOffline(offline)
    registerFilesystemWatcherHandlers()
    const watchWorktree = fake.handle.mock.calls.find(
      ([channel]) => channel === 'fs:watchWorktree'
    )![1]
    const renderer = { ...sender, id: 2, send: vi.fn() }

    expect(await watchWorktree({ sender: renderer }, { worktreePath: root })).toBe(result)
    expect(renderer.send.mock.calls.filter(([channel]) => channel === 'fs:watchPaused')).toEqual([
      ['fs:watchPaused', { worktreePath: root, paused: true }]
    ])
  })
})

it("stats a drive-mount event through its Windows drive, keeping the distro's share untouched", async () => {
  const root = {
    listeners: new Map([[1, sender]]),
    batch: { statAbortController: new AbortController() }
  }
  await tryStatIsDirectory(
    `${DRIVE_MOUNT_ROOT}\\lib`,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the stat reads only listeners and the batch's abort signal.
    root as unknown as Parameters<typeof tryStatIsDirectory>[1]
  )
  expect(fake.statWithoutArchiveLock).toHaveBeenCalledWith('C:\\src\\proj\\lib')
})
