import {
  onMainWindowBecameVisible,
  onMainWindowHidden
} from '../window/visibility/main-window-visibility'
import { anyWindowVisible, hasLiveFullWindowOrFallback } from '../host/full-window-broadcast-port'
import { notifyWatchedWorktreeCatalogChanged } from '../ipc/worktrees/listing/watched-worktree-catalog-notification'
import { notifyWorktreeGitStatusMetadataChanged } from '../ipc/worktrees/worktree-change-notifications'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { BACKEND_CATALOG_IPC_INVOKE_CHANNELS } from '../../shared/backend/backend-runtime-contract'
import {
  closeTestStores,
  createStore,
  makeRepo,
  testState,
  withPlatform
} from '../persistence/persistence-test-harness'
import { getCompletedNestedRepoScan } from '../ipc/repos/nested-repo-scan-ipc'
import { OrcaRuntimeService } from '../runtime/orca-runtime'
import { getDefaultPersistedState } from '../../shared/orca-profiles/constants'
import { prepareWindowsHostGitEnvironment } from '../git/command-runner/host-routing/windows-host-git-environment'
import * as windowsShell from '../startup/shell-environment/windows-shell-path-hydration'
import {
  installBackendWindowsGitEnvironment,
  registerBackendCatalogIpcHandlers
} from './backend-catalog-ipc-registration'
import { createBackendCoreIpcHost } from './backend-core-ipc-host'

vi.mock('../window/app-window-routing', () => {
  throw new Error('Backend catalog loaded desktop window routing')
})
vi.mock('electron', () => {
  throw new Error('Backend catalog loaded Electron')
})

it('shares one catalog between desktop and runtime mutations and broadcasts each change once', async () => {
  testState.dir = await mkdtemp(join(tmpdir(), 'backend-catalog-'))
  const store = createStore()
  store.addRepo(makeRepo({ path: testState.dir }))
  const runtime = new OrcaRuntimeService(store)
  const progress: unknown[] = []
  const host = createBackendCoreIpcHost({
    sendToRenderer(sender, channel, args) {
      progress.push([sender, channel, ...args])
    }
  })
  const registered = new Set<string>()
  const events: unknown[] = []
  const dispose = registerBackendCatalogIpcHandlers({
    registrar: {
      ...host.registrar,
      handle(channel, listener) {
        registered.add(channel)
        host.registrar.handle(channel, listener)
      }
    },
    runtime,
    store,
    userDataPath: testState.dir,
    hostSend: async (sender, channel, args) => {
      events.push([sender, channel, args])
    }
  })
  const invoke = (
    channel: (typeof BACKEND_CATALOG_IPC_INVOKE_CHANNELS)[number],
    ...args: unknown[]
  ) => host.invoke({ channel, args, senderId: 41 }, new AbortController().signal)
  try {
    expect(registered.size).toBe(96)
    expect(registered).toEqual(new Set(BACKEND_CATALOG_IPC_INVOKE_CHANNELS))
    await invoke('projectGroups:create', { name: 'Desktop' })
    await runtime.createProjectGroup({ name: 'Remote' })
    expect(await invoke('projectGroups:list')).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'Desktop' }),
        expect.objectContaining({ name: 'Remote' })
      ])
    )
    const preset = await invoke('sparsePresets:save', {
      repoId: 'r1',
      name: 'Docs',
      directories: ['docs']
    })
    expect(await invoke('sparsePresets:list', { repoId: 'r1' })).toEqual([preset])
    expect(events).toEqual([
      [null, 'repos:changed', []],
      [null, 'repos:changed', []],
      [null, 'sparsePresets:changed', [{ repoId: 'r1' }]]
    ])

    const parentPath = join(testState.dir, 'group')
    const group = store.createProjectGroup({
      name: 'Group',
      parentPath,
      createdFrom: 'folder-scan'
    })
    store.addRepo(makeRepo({ id: 'anchor', path: parentPath, kind: 'folder' }))
    store.addRepo(
      makeRepo({ id: 'member', path: join(parentPath, 'child'), projectGroupId: group.id })
    )
    events.length = 0
    expect(
      await invoke('projectGroups:upgradeToMultiRepoProject', { groupId: group.id })
    ).toMatchObject({ upgraded: true, repoId: 'anchor' })
    expect(events).toEqual([
      [null, 'repos:changed', []],
      [null, 'worktrees:changed', [{ repoId: 'anchor' }]]
    ])

    await mkdir(join(parentPath, 'child', '.git'), { recursive: true })
    const scan = (scanId: string, reportProgress: boolean) =>
      invoke('projectGroups:scanNested', { path: parentPath, scanId, options: { reportProgress } })
    const quiet = await scan('refresh', false)
    expect(getCompletedNestedRepoScan({ scanId: 'refresh', parentPath })).toBe(quiet)
    expect(progress).toEqual([])
    const live = await scan('interactive', true)
    expect(live).toMatchObject({
      ...getCompletedNestedRepoScan({ scanId: 'refresh', parentPath }),
      durationMs: expect.any(Number)
    })
    expect(progress).toEqual([
      [
        41,
        'projectGroups:scanNestedProgress',
        {
          scanId: 'interactive',
          scan: expect.objectContaining({
            repos: [expect.objectContaining({ displayName: 'child' })]
          })
        }
      ]
    ])
    const pending = scan('batch', false)
    expect(await invoke('projectGroups:cancelNestedScan', { scanId: 'batch' })).toBe(true)
    expect(await pending).toMatchObject({ stopped: true })
    expect(progress).toHaveLength(1)
  } finally {
    await dispose()
    host.dispose()
    await closeTestStores()
    await rm(testState.dir, { recursive: true, force: true })
  }
})

it('refreshes the first backend Git environment after the Windows profile loads', async () => {
  const probe = Promise.withResolvers<void>()
  const hydration = windowsShell.createWindowsShellPathHydration({
    configure: () => {},
    resolveGitBashPath: () => null,
    resolvePowerShellChain: (family) => [family],
    hydrate: async () => {
      await probe.promise
      return { ok: true, segments: ['C:\\profile-git'], failureReason: 'none' }
    },
    merge: (segments) => {
      process.env.Path = segments.join(';')
      return segments
    }
  })
  const factory = vi
    .spyOn(windowsShell, 'createWindowsShellPathHydration')
    .mockReturnValue(hydration)
  const settings = getDefaultPersistedState(tmpdir()).settings
  const store = { getSettings: () => settings, onSettingsChanged: () => () => {} }
  const git = {
    binary: 'git',
    command: 'git',
    args: ['init'],
    cwd: 'C:\\repo',
    wsl: null,
    wslMode: null
  }
  vi.stubEnv('Path', 'C:\\Windows')
  try {
    await withPlatform('win32', async () => {
      const cleanup = await installBackendWindowsGitEnvironment(store, true)
      try {
        const ready = prepareWindowsHostGitEnvironment(git, { Path: 'C:\\Windows' })
        probe.resolve()
        expect(await ready).toEqual({ Path: 'C:\\profile-git' })
      } finally {
        cleanup()
      }
      expect(prepareWindowsHostGitEnvironment(git, undefined)).toBeNull()
    })
  } finally {
    factory.mockRestore()
    vi.unstubAllEnvs()
  }
})

it('attributes folder creation to its sender and releases watcher signals on shutdown', async () => {
  testState.dir = await mkdtemp(join(tmpdir(), 'backend-worktrees-'))
  const store = createStore()
  store.addRepo(makeRepo({ id: 'folder', path: testState.dir, kind: 'folder' }))
  const runtime = new OrcaRuntimeService(store)
  const events: unknown[] = []
  const host = createBackendCoreIpcHost({
    sendToRenderer: (id, channel, args) => events.push([id, channel, ...args])
  })
  const dispose = registerBackendCatalogIpcHandlers({
    registrar: host.registrar,
    store,
    runtime,
    userDataPath: testState.dir,
    hostSend: async (id, channel, args) => {
      events.push([id, channel, ...args])
    }
  })
  const signal = new AbortController().signal
  const visibility = (live: boolean, visible: boolean) =>
    host.notify({
      channel: 'window:visibility',
      senderId: 0,
      args: [{ live, visible, focused: false, battery: false }]
    })
  const transitions: string[] = []
  const offShow = onMainWindowBecameVisible(() => transitions.push('show'))
  const offHide = onMainWindowHidden(() => transitions.push('hide'))
  vi.stubEnv('ORCA_BACKGROUND_LAUNCH', '')
  vi.stubEnv('ORCA_ORCAD_SIDECAR', '')
  vi.stubEnv('ORCA_E2E_HEADLESS', '')
  vi.stubEnv('ORCA_E2E_HEADFUL', '')
  try {
    expect(anyWindowVisible()).toBe(true)
    visibility(true, true)
    expect(anyWindowVisible()).toBe(true)
    visibility(true, true)
    visibility(true, false)
    expect(anyWindowVisible()).toBe(false)
    expect(hasLiveFullWindowOrFallback(null)).toBe(true)
    const created = await host.invoke(
      {
        channel: 'worktrees:create',
        senderId: 17,
        senderWindow: { kind: 'project', windowKey: 'project-17' },
        args: [{ repoId: 'folder', name: 'Proof', windowKey: 'forged' }]
      },
      signal
    )
    expect(created).toMatchObject({ ownerWindowKey: 'main', worktree: { displayName: 'Proof' } })
    expect(events).toEqual([
      [null, 'worktrees:changed', { repoId: 'folder' }],
      [17, 'ownership:createdElsewhere', expect.objectContaining({ windowKey: 'main' })]
    ])
    events.length = 0
    runtime.notifyWorktreesChanged('folder')
    notifyWatchedWorktreeCatalogChanged(null, 'folder')
    notifyWorktreeGitStatusMetadataChanged(null, 'folder')
    expect(events).toEqual([
      [null, 'worktrees:changed', { repoId: 'folder' }],
      [null, 'worktrees:changed', { repoId: 'folder' }],
      [null, 'worktrees:gitStatusMetadataChanged', { repoId: 'folder' }]
    ])
    visibility(false, false)
    expect(hasLiveFullWindowOrFallback(null)).toBe(false)
    visibility(true, true)
    await dispose()
    visibility(true, false)
    expect(transitions).toEqual(['show', 'hide', 'show'])
    await expect(
      host.invoke(
        { channel: 'worktrees:listRetiredNames', senderId: 17, args: [{ repoId: 'folder' }] },
        signal
      )
    ).rejects.toThrow('not registered')
    await expect(
      host.invoke({ channel: 'workspaceCleanup:getCachedScan', senderId: 17, args: [] }, signal)
    ).rejects.toThrow('not registered')
    await expect(
      host.invoke({ channel: 'workspaceSpace:getCachedAnalysis', senderId: 17, args: [] }, signal)
    ).rejects.toThrow('not registered')
    events.length = 0
    runtime.notifyWorktreesChanged('folder')
    expect(events).toEqual([])
  } finally {
    vi.unstubAllEnvs()
    offShow()
    offHide()
    await dispose()
    host.dispose()
    await closeTestStores()
    await rm(testState.dir, { recursive: true, force: true })
  }
})
