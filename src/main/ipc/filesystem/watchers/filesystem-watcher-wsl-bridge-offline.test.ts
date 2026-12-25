// Slice 10: opening an offline bridge project never probes WSL, stats over 9P or spawns the WSL
// watcher. Gate off (the control), the same project installs its watcher as today.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LocalWatcherInstallToken } from './filesystem-watcher-lifecycle-state'

const fake = vi.hoisted(() => ({
  handle: vi.fn(),
  stat: vi.fn(async () => ({ isDirectory: () => true })),
  createWslWatcher: vi.fn(async () => ({ listeners: new Map() })),
  blockedWslDistroForPath: vi.fn(async () => null)
}))

vi.mock('electron', () => ({ ipcMain: { handle: fake.handle } }))
vi.mock('node:fs/promises', () => ({ stat: fake.stat }))
vi.mock('./filesystem-watcher-wsl', () => ({ createWslWatcher: fake.createWslWatcher }))
vi.mock('../../../wsl/filesystem/wsl-unc-access-gate', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  blockedWslDistroForPath: fake.blockedWslDistroForPath
}))

const { installLocalWatcher } = await import('./filesystem-watcher-local-install')
const { registerFilesystemWatcherHandlers } = await import('./filesystem-watcher-handlers')
const { noteWslBridgeOffline, resetWslBridgeOfflineForTests, setWslBridgeOfflineProjectRoots } =
  await import('../../../wsl/host-lifecycle/wsl-bridge-offline')

const ROOT = '\\\\wsl.localhost\\Ubuntu\\home\\me\\repo'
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

describe('watching a leftover bridge project', () => {
  beforeEach(() => {
    Object.defineProperty(process, 'platform', { value: 'win32' })
    setWslBridgeOfflineProjectRoots(() => [ROOT])
    vi.clearAllMocks()
  })
  afterEach(() => {
    Object.defineProperty(process, 'platform', platform)
    resetWslBridgeOfflineForTests()
  })

  it('gate off: probes, stats and spawns the WSL watcher as today', async () => {
    const key = `${ROOT}-off`
    expect(await installLocalWatcher(key, ROOT, ROOT, token(), vi.fn())).toBe('installed')
    expect(fake.blockedWslDistroForPath).toHaveBeenCalled()
    expect(fake.stat).toHaveBeenCalled()
    expect(fake.createWslWatcher).toHaveBeenCalled()
  })

  it('gate on: no probe, no 9P stat, no watcher spawn, and no retry scheduled', async () => {
    noteWslBridgeOffline(true)
    const scheduleRetry = vi.fn()
    const key = `${ROOT}-on`
    expect(await installLocalWatcher(key, ROOT, ROOT, token(), scheduleRetry)).toBe('unavailable')
    expect(fake.blockedWslDistroForPath).not.toHaveBeenCalled()
    expect(fake.stat).not.toHaveBeenCalled()
    expect(fake.createWslWatcher).not.toHaveBeenCalled()
    expect(scheduleRetry).not.toHaveBeenCalled()
  })

  it('gate on: answers the renderer "unavailable" and tells it watching is paused', async () => {
    noteWslBridgeOffline(true)
    registerFilesystemWatcherHandlers()
    const watchWorktree = fake.handle.mock.calls.find(
      ([channel]) => channel === 'fs:watchWorktree'
    )![1]
    const renderer = { ...sender, id: 2, send: vi.fn() }

    expect(await watchWorktree({ sender: renderer }, { worktreePath: ROOT })).toBe('unavailable')
    expect(renderer.send.mock.calls.filter(([channel]) => channel === 'fs:watchPaused')).toEqual([
      ['fs:watchPaused', { worktreePath: ROOT, paused: true }]
    ])
  })
})
