// Slice 10, the surfaces around the chokepoint: a folder workspace's terminal, Remove and its
// archive step, the WSL hosts switch off in main, and the capability the window reads.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as ChildProcess from 'node:child_process'
import type * as Fs from 'node:fs'

const isDaemonSessionProvenLive = vi.hoisted(() => vi.fn(async () => false))
vi.mock('../../runtime/terminal/stop/terminal-update-admission', () => ({
  isDaemonSessionProvenLive
}))
// Counts every process Orca could start (wsl.exe included) and every 9P stat or read.
const spawned = vi.hoisted(() => vi.fn())
vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof ChildProcess>()
  const spy =
    (name: string) =>
    (...args: unknown[]) => {
      spawned(name, args[0])
      throw new Error(`unexpected ${name}`)
    }
  return { ...actual, spawn: spy('spawn'), execFile: spy('execFile') }
})
const touched = vi.hoisted(() => vi.fn())
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof Fs>()
  const guard =
    <A extends unknown[], R>(fn: (...a: A) => R) =>
    (...args: A): R => {
      if (String(args[0]).startsWith('\\\\wsl')) {
        touched(args[0])
      }
      return fn(...args)
    }
  const fs = {
    ...actual,
    existsSync: guard(actual.existsSync),
    readFileSync: guard(actual.readFileSync)
  }
  return { ...fs, default: fs }
})

const { assertFolderWorkspacePtyPathUsable, assertWorkspaceAcceptsNewPty } =
  await import('../../ipc/pty/host-env/spawn-cwd')
const { RuntimeRepositorySettingsController } =
  await import('../../runtime/repositories/runtime-repository-settings-controller')
const { gateFolderWorkspaceRemovalOnArchiveHook } =
  await import('../../workspaces/removal/folder-workspace-archive-hook')
const { wslHostFocusRefused } = await import('./wsl-host-switch-off-gate')
const { connectWslHostForUser } = await import('./wsl-host-user-connect')
const { WSL_HOSTS_DISABLED_MESSAGE } = await import('./wsl-host-add-admission')
const { noteWslBridgeOffline, resetWslBridgeOfflineForTests, setWslBridgeOfflineProjectRoots } =
  await import('./wsl-bridge-offline')
const { WslBridgeOfflineError } = await import('../filesystem/wsl-unc-access-gate')
const { wslHostCapability } = await import('../../ipc/wsl/wsl-host-capability')

const FOLDER = '\\\\wsl.localhost\\Ubuntu\\home\\dev\\notes'
const REPO = '\\\\wsl.localhost\\Ubuntu\\home\\dev\\app'
const folderRow = {
  id: 'f1',
  projectGroupId: 'g1',
  name: 'notes',
  folderPath: FOLDER,
  executionHostId: 'local',
  linkedTask: null,
  comment: '',
  isArchived: false,
  isUnread: false,
  isPinned: false
}
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the spawn checks read only these three lists.
const store = {
  getFolderWorkspaces: () => [folderRow],
  getProjectGroups: () => [],
  getRepos: () => []
} as never
const repo = { id: 'r1', path: REPO, displayName: 'app', badgeColor: '#000', addedAt: 1 }
const platform = Object.getOwnPropertyDescriptor(process, 'platform')!

describe('the offline bridge around its chokepoint', () => {
  beforeEach(() => {
    Object.defineProperty(process, 'platform', { value: 'win32' })
    setWslBridgeOfflineProjectRoots(() => [FOLDER, REPO])
    noteWslBridgeOffline(true)
    vi.clearAllMocks()
  })
  afterEach(() => {
    Object.defineProperty(process, 'platform', platform)
    resetWslBridgeOfflineForTests()
  })

  it("refuses a folder workspace's terminal before its folder stat", async () => {
    await expect(
      Promise.resolve(assertFolderWorkspacePtyPathUsable(store, 'folder:f1', false, null))
    ).rejects.toBeInstanceOf(WslBridgeOfflineError)
    expect(touched).not.toHaveBeenCalled()
  })

  it('lets a live folder-workspace session reattach with no cwd, and refuses a new one', async () => {
    isDaemonSessionProvenLive.mockResolvedValue(true)
    await expect(
      Promise.resolve(assertWorkspaceAcceptsNewPty(store, 'folder:f1', 'live', undefined))
    ).resolves.toBeUndefined()
    isDaemonSessionProvenLive.mockResolvedValue(false)
    await expect(
      Promise.resolve(assertWorkspaceAcceptsNewPty(store, 'folder:f1', 'new', undefined))
    ).rejects.toBeInstanceOf(WslBridgeOfflineError)
    expect(touched).not.toHaveBeenCalled()
  })

  it('Remove finishes with no wsl.exe and no 9P touch', async () => {
    const removeProjectForHost = vi.fn()
    const settings = new RuntimeRepositorySettingsController({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: remove reads getRepos and removeProjectForHost.
      getStore: () => ({ getRepos: () => [repo], removeProjectForHost }) as never,
      resolveRepo: async () => repo,
      forgetTerminalTopology: () => undefined,
      invalidateResolvedWorktrees: () => undefined,
      invalidateWorktreeScan: () => undefined,
      notifyReposChanged: () => undefined,
      notifyWorktreesChanged: () => undefined
    })
    await expect(settings.remove(repo)).resolves.toEqual({ removed: true })
    expect(removeProjectForHost).toHaveBeenCalledWith(repo)
    expect(spawned).not.toHaveBeenCalled()
    expect(touched).not.toHaveBeenCalled()
  })

  it("skips a workspace's archive hook: no orca.yaml read over 9P, no script in the distro", async () => {
    // A Settings archive script needs no orca.yaml read, so only the offline skip stops it.
    const hookSettings = { mode: 'auto' as const, scripts: { setup: '', archive: 'make clean' } }
    const result = await gateFolderWorkspaceRemovalOnArchiveHook({
      repo: { ...repo, hookSettings },
      worktreeId: 'folder:f1',
      displayName: 'notes',
      workspacePath: FOLDER,
      runArchive: true,
      allowFailure: false,
      runtimeTarget: () => undefined
    })
    expect(result).toBeUndefined()
    expect(touched).not.toHaveBeenCalled()
    expect(spawned).not.toHaveBeenCalled()
  })

  it('with the WSL hosts switch off, main never connects a host on focus, even one used before', () => {
    const gate = { deps: { isEnabled: () => false }, ready: new Map([['ubuntu', 1]]) }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the gate reads only the distro.
    const record = { distro: 'Ubuntu' } as never
    expect(wslHostFocusRefused(gate, record)).toBe(true)
    noteWslBridgeOffline(false)
    // Today (gate off): a host that reached Ready keeps reconnecting on focus.
    expect(wslHostFocusRefused(gate, record)).toBe(false)
  })

  it("with the switch off, main refuses even the user's own Connect", async () => {
    const connect = vi.fn(async () => ({}))
    const port = {
      deps: { isEnabled: () => false, hasServerFiles: () => true, userDataPath: () => '/tmp' },
      connector: { connect },
      removing: new Set<string>(),
      parked: new Set<string>()
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the user connect reads only these fields.
    const userConnect = () => connectWslHostForUser(port as never, wslRecord as never, opts)
    const wslRecord = { environmentId: 'wsl-1', distro: 'Ubuntu' }
    const opts = { withdrawPendingRemoval: false }
    await expect(userConnect()).rejects.toThrow(WSL_HOSTS_DISABLED_MESSAGE)
    expect(connect).not.toHaveBeenCalled()
    noteWslBridgeOffline(false)
    // Today (gate off): the switch governs new work only, and Connect connects a saved host.
    await expect(userConnect()).resolves.toBeUndefined()
    expect(connect).toHaveBeenCalledWith('Ubuntu', {})
  })

  it("tells the window this run's answer through the host capability", () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the capability reads only settings.
    const settingsStore = { getSettings: () => ({}) } as never
    const wsl = { hasServerFiles: () => true }
    expect(wslHostCapability(wsl, settingsStore).bridgeOffline).toBe(true)
    noteWslBridgeOffline(false)
    expect(wslHostCapability(wsl, settingsStore).bridgeOffline).toBe(false)
  })
})
