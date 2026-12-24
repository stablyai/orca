import { afterEach, describe, expect, it, vi } from 'vitest'
import { parsePluginManifest } from '../../../shared/plugins/manifest/plugin-manifest'
import { PLUGIN_EVENT_PAYLOAD_SCHEMAS } from '../../../shared/plugins/events/plugin-events'
import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import type { PluginPanelPush } from '../../../shared/plugins/workers/plugin-panel-bridge-protocol'
import {
  resolveWorkspaceContextTarget,
  type ActiveWorkspaceContext,
  type WorkspaceContextTarget
} from '../../runtime/terminal/wait/active-worktree-context-fallback'
import { setupLayoutOwnerRuntime } from '../../runtime/terminal/layout/orca-runtime-layout-owner-start-fixture'
import { WindowOwnershipState } from '../../runtime/window-ownership/window-ownership-state'
import { createNoopWindowOwnershipPorts } from '../../runtime/window-ownership/window-ownership-validation'
import type { ValidDiscoveredPlugin } from '../discovery/plugin-discovery'
import { LazyPluginPanelBridge } from '../panels/lazy-plugin-panel-bridge'
import { PluginPanelBridge } from '../panels/plugin-panel-bridge'
import type { PluginWorkerHandle } from '../workers/parent-process/plugin-host-process-types'
import { getBoundPluginHostMethod } from '../workers/host-api/plugin-host-method-bindings'
import {
  bindPluginHostServices,
  type PluginRuntimeDelegate
} from '../workers/host-api/plugin-host-service-bindings'
import { UNSCOPED_PLUGIN_HOST_CALL } from '../workers/host-api/plugin-host-call-scope'
import { pluginRuntimeDelegate } from './plugin-runtime-binding'
import {
  pluginServiceWorkspaceChangeEvents,
  watchPluginWorkspaceContext
} from './plugin-workspace-context-watcher'

function makePlugin(input: {
  id: string
  main?: string
  events?: { on: 'workspace.changed' }[]
}): ValidDiscoveredPlugin {
  const parsed = parsePluginManifest({
    manifestVersion: 2,
    id: input.id,
    name: input.id,
    version: '1.0.0',
    engines: { orca: '>=1.4.246' },
    execution: input.main ? 'trusted-worker' : 'sandboxed-ui',
    ...(input.main ? { main: input.main } : {}),
    contributes: {
      panels: [{ id: input.id, title: input.id, entry: 'panel.html' }],
      ...(input.events ? { events: input.events } : {})
    },
    capabilities: [{ kind: 'workspace:read' }]
  })
  if (!parsed.ok) {
    throw new Error(parsed.error)
  }
  return {
    pluginKey: `acme.${input.id}`,
    rootDir: `/tmp/acme-${input.id}`,
    manifest: parsed.manifest,
    consentFingerprint: `fp-${input.id}`,
    contentHash: null,
    isDev: true
  }
}

const PANEL_PLUGIN = makePlugin({ id: 'notes' })
const WORKER_PLUGIN = makePlugin({
  id: 'watcher',
  main: 'worker.mjs',
  events: [{ on: 'workspace.changed' }]
})

function catalogEntry(id: string, displayName: string, hostId: ExecutionHostId = 'local') {
  return {
    id,
    identity: { key: `wt2:${hostId}:${id}` },
    hostId,
    displayName,
    git: { path: `/repo/${displayName}`, branch: `refs/heads/${displayName}` }
  }
}

function workspaceNames(pushes: readonly PluginPanelPush[]): (string | null)[] {
  const names: (string | null)[] = []
  for (const push of pushes) {
    if (push.kind !== 'event' || push.event !== 'workspace.changed') {
      continue
    }
    const parsed = PLUGIN_EVENT_PAYLOAD_SCHEMAS['workspace.changed'].safeParse(push.payload)
    if (parsed.success) {
      names.push(parsed.data.context?.displayName ?? null)
    }
  }
  return names
}

function fakeWorkerHandle(onEvent: (payload: unknown) => void): PluginWorkerHandle {
  return {
    commands: [],
    invokeCommand: async () => null,
    deliverEvent: (_event, payload) => onEvent(payload),
    requestFromPanel: async () => null,
    runHook: async () => ({}),
    notifyDataChanged: () => {},
    lastActivityAt: () => 0,
    inFlightCount: () => 0,
    dispose: async () => {},
    kill: () => {},
    onExit: () => {}
  }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('per-window workspace.readContext and workspace.changed', () => {
  it('routes workspace.readContext through windowOwnership and omits local twin terminals for remote targets', async () => {
    const prepared = getBoundPluginHostMethod('workspace.readContext')!.prepare(undefined)
    if (!prepared.ok) {
      throw new Error(prepared.issue)
    }
    const ownership = new WindowOwnershipState()
    ownership.viewsByWindow.set('win-2', {
      activeWorkspace: { hostId: 'runtime:peer-1', workspaceKey: 'folder:shared' },
      activeRepoId: null
    })
    ownership.viewsByWindow.set('win-3', { activeWorkspace: null, activeRepoId: null })
    ownership.viewsByWindow.set('win-4', {
      activeWorkspace: { hostId: 'ssh:box-1', workspaceKey: 'folder:shared' },
      activeRepoId: null
    })
    ownership.viewsByWindow.set('win-5', {
      activeWorkspace: { hostId: 'local', workspaceKey: 'folder:gone-local' },
      activeRepoId: null
    })
    const listTerminals = vi.fn(
      async (
        _selector?: string,
        limit = 50,
        opts?: { includeVisualLayouts?: boolean; executionHostId?: string }
      ) => {
        const all = [
          { handle: 'term-local', title: 'local-zsh', executionHostId: 'local' },
          { handle: 'term-ssh', title: 'ssh-zsh', executionHostId: 'ssh:box-1' }
        ]
        const filtered = opts?.executionHostId
          ? all.filter((row) => row.executionHostId === opts.executionHostId)
          : all
        return { terminals: filtered.slice(0, limit) }
      }
    )

    const delegate = pluginRuntimeDelegate(
      {
        resolveActiveWorktreeContext: (target?: WorkspaceContextTarget) =>
          resolveWorkspaceContextTarget({
            target,
            session: {
              activeWorkspaceKey: 'folder:shared',
              activeWorkspaceExecutionHostId: 'local'
            },
            resolveCatalog: async (selector, scope) => {
              if (selector === 'id:folder:shared' && scope?.requiredHostId === 'local') {
                return {
                  id: 'folder:shared',
                  hostId: 'local',
                  displayName: 'local-main',
                  git: { path: '/local/shared', branch: 'local-main' }
                }
              }
              if (selector === 'id:folder:shared' && scope?.requiredHostId === 'ssh:box-1') {
                return {
                  id: 'folder:shared',
                  hostId: 'ssh:box-1',
                  displayName: 'ssh-box',
                  git: { path: '/remote/box', branch: 'ssh-box' }
                }
              }
              if (selector === 'id:folder:gone-local' && scope === undefined) {
                return {
                  id: 'folder:gone-local',
                  hostId: 'ssh:box-1',
                  displayName: 'wrong-remote-twin',
                  git: { path: '/remote/gone-local', branch: 'wrong-remote-twin' }
                }
              }
              throw new Error('not in local catalog')
            },
            store: null,
            paired: {
              workspaceContext: async (hostId, worktreeId) =>
                hostId === 'runtime:peer-1' && worktreeId === 'folder:shared'
                  ? {
                      worktreeId,
                      path: '/remote/shared',
                      branch: 'remote-peer',
                      displayName: 'remote-peer'
                    }
                  : null
            }
          }),
        windowOwnership: {
          activeWorkspaceOf: (wk) => ownership.viewsByWindow.get(wk)?.activeWorkspace ?? null
        },
        listTerminals,
        sendTerminal: async () => ({ accepted: false }),
        dispatchPluginNotification: async () => ({ delivered: false }),
        listAgentTasksByPaneKey: () => ({}),
        requireStore: () => ({ getSettings: () => ({}) })
      },
      () => [],
      undefined,
      (wcId) =>
        wcId === 2
          ? 'win-2'
          : wcId === 3
            ? 'win-3'
            : wcId === 4
              ? 'win-4'
              : wcId === 5
                ? 'win-5'
                : null
    )
    const services = bindPluginHostServices({ delegate, pluginsDataDir: '/tmp/unused' })

    const read = (surface: 'worker' | 'panel', callerWebContentsId?: number) =>
      prepared
        .execute({
          pluginId: PANEL_PLUGIN.pluginKey,
          surface,
          services,
          scope: { ...UNSCOPED_PLUGIN_HOST_CALL, callerWebContentsId }
        })
        .then((res) => res?.value)

    expect(await read('worker')).toEqual({
      workspaceId: 'folder:shared',
      branch: 'local-main',
      displayName: 'local-main',
      terminals: [{ id: 'term-local', title: 'local-zsh' }]
    })
    expect(await read('panel', 2)).toEqual({
      workspaceId: 'folder:shared',
      branch: 'remote-peer',
      displayName: 'remote-peer',
      terminals: []
    })
    expect(await read('panel', 3)).toBeNull()
    expect(await read('panel', 4)).toEqual({
      workspaceId: 'folder:shared',
      branch: 'ssh-box',
      displayName: 'ssh-box',
      terminals: [{ id: 'term-ssh', title: 'ssh-zsh' }]
    })
    // A missing explicit local window target must stay null rather than matching an unscoped remote twin.
    expect(await read('panel', 5)).toBeNull()
    expect(listTerminals).toHaveBeenCalledTimes(2)
    expect(listTerminals).toHaveBeenNthCalledWith(1, 'id:folder:shared', 50, {
      includeVisualLayouts: false,
      executionHostId: 'local'
    })
    expect(listTerminals).toHaveBeenNthCalledWith(2, 'id:folder:shared', 50, {
      includeVisualLayouts: false,
      executionHostId: 'ssh:box-1'
    })

    // RuntimeTerminalList filters by executionHostId before applying `limit`, so colliding
    // local PTYs cannot crowd out an SSH workspace's terminal under a bounded listing.
    const { runtime } = setupLayoutOwnerRuntime()
    runtime.registerPty('pty-local-1', 'folder:shared', null)
    runtime.registerPty('pty-local-2', 'folder:shared', null)
    runtime.registerPty('ssh:box-1@@pty-1', 'folder:shared', 'box-1')
    const sshListed = await runtime.listTerminals('id:folder:shared', 1, {
      includeVisualLayouts: false,
      executionHostId: 'ssh:box-1'
    })
    expect(sshListed.terminals.map((t) => t.ptyId)).toEqual(['ssh:box-1@@pty-1'])
    expect(sshListed.totalCount).toBe(1)
    expect(sshListed.truncated).toBe(false)
  })

  it('isolates workspace.changed per window via WindowOwnershipState, avoids spurious worker wakes, and stops on dispose', async () => {
    vi.useFakeTimers()
    const ports = createNoopWindowOwnershipPorts()
    const ownership = new WindowOwnershipState()
    ownership.claimsByWindow.set('win-2', [
      { kind: 'workspace', hostId: 'local', workspaceKey: 'b' }
    ])
    ownership.viewsByWindow.set('win-2', {
      activeWorkspace: { hostId: 'local', workspaceKey: 'b' },
      activeRepoId: 'repo-1'
    })
    const catalog = new Map([
      ['a', catalogEntry('a', 'alpha')],
      ['b', catalogEntry('b', 'beta')],
      ['c', catalogEntry('c', 'charlie')],
      ['d', catalogEntry('d', 'delta')]
    ])
    let mainWorkspaceKey = 'a'
    const sessionListeners = new Set<() => void>()
    const workerEvents: unknown[] = []
    let workerEnsures = 0
    let ownershipNotifications = 0
    ownership.onStateChanged(() => {
      ownershipNotifications += 1
    })

    const delegate = pluginRuntimeDelegate(
      {
        resolveActiveWorktreeContext: (target?: WorkspaceContextTarget) =>
          resolveWorkspaceContextTarget({
            target,
            session: {
              activeWorktreeId: mainWorkspaceKey,
              activeWorkspaceExecutionHostId: 'local'
            },
            resolveCatalog: async (selector) => {
              const entry = catalog.get(selector.replace(/^id:/, ''))
              if (!entry) {
                throw new Error('missing')
              }
              return entry
            },
            store: null,
            paired: null
          }),
        windowOwnership: {
          activeWorkspaceOf: (wk) => ownership.viewsByWindow.get(wk)?.activeWorkspace ?? null
        },
        listTerminals: async () => ({ terminals: [] }),
        sendTerminal: async () => ({ accepted: false }),
        dispatchPluginNotification: async () => ({ delivered: false }),
        listAgentTasksByPaneKey: () => ({}),
        requireStore: () => ({ getSettings: () => ({}) })
      },
      () => [],
      undefined,
      (wcId) => (wcId === 2 ? 'win-2' : null)
    )
    const plugins = [PANEL_PLUGIN, WORKER_PLUGIN]
    const panelBridge = new LazyPluginPanelBridge({
      findApprovedPlugin: (key) => plugins.find((p) => p.pluginKey === key) ?? null,
      grantedCapabilities: () => ['workspace:read'],
      ensureWorker: async () => {
        throw new Error('unused')
      },
      runningWorker: () => null,
      log: () => () => {},
      runtimeDelegate: () => delegate
    })
    const events = pluginServiceWorkspaceChangeEvents({
      options: { isPluginSystemEnabled: () => true },
      panelBridge,
      eventDelivery: {
        plugins: () => plugins,
        ensureWorker: async () => {
          workerEnsures += 1
          return fakeWorkerHandle((payload) => workerEvents.push(payload))
        },
        isRuntimeApproved: () => true,
        grantedCapabilities: () => ['workspace:read'],
        logWarning: () => () => {}
      },
      getDiscovered: () => plugins,
      isApprovedPlugin: () => true
    })
    const stop = watchPluginWorkspaceContext({
      delegate,
      events,
      onSessionWritten: (fn) => {
        sessionListeners.add(fn)
        return () => sessionListeners.delete(fn)
      },
      onStateWritten: () => () => {},
      onWindowOwnershipChanged: (fn) => ownership.onStateChanged(fn),
      delayMs: 150
    })

    const openPanel = async (panelId: string, webContentsId: number) => {
      const pushes: PluginPanelPush[] = []
      await panelBridge.open(
        { id: panelId, surface: 'panel', contributionId: 'notes' },
        PANEL_PLUGIN.pluginKey,
        (push) => pushes.push(push),
        { webContentsId }
      )
      await panelBridge.subscribe(PANEL_PLUGIN.pluginKey, panelId, 'workspace.changed')
      return pushes
    }

    try {
      // Secondary ownership update before any main baseline must not wake dormant workers.
      const secPushes = await openPanel('p-sec-1', 2)
      await vi.advanceTimersByTimeAsync(0)
      expect(workspaceNames(secPushes)).toEqual(['beta'])
      expect(workerEnsures).toBe(0)

      // Repo-only view patches must not trigger ownership notifications.
      ownership.updateWindowView(ports, 'win-2', { activeRepoId: 'repo-other' })
      expect(ownershipNotifications).toBe(0)

      // Switching the secondary window's active workspace updates only its own panels.
      ownership.updateWindowView(ports, 'win-2', {
        activeWorkspace: { hostId: 'local', workspaceKey: 'd' }
      })
      expect(ownershipNotifications).toBe(1)
      await vi.advanceTimersByTimeAsync(150)
      expect(workspaceNames(secPushes)).toEqual(['beta', 'delta'])
      expect(workerEnsures).toBe(0)

      // Opening a main panel seeds only the panel baseline; a subsequent same-context session write
      // delivers the initial worker event without duplicating the main panel.
      const mainPushes = await openPanel('p-main', 1)
      await vi.advanceTimersByTimeAsync(0)
      expect(workspaceNames(mainPushes)).toEqual(['alpha'])
      expect(workerEnsures).toBe(0)

      sessionListeners.forEach((fn) => fn())
      await vi.advanceTimersByTimeAsync(150)
      expect(workspaceNames(mainPushes)).toEqual(['alpha'])
      expect(workerEnsures).toBe(1)
      expect(workerEvents).toHaveLength(1)

      // Main session change updates main panel and workers without disturbing win-2.
      mainWorkspaceKey = 'c'
      sessionListeners.forEach((fn) => fn())
      await vi.advanceTimersByTimeAsync(150)
      expect(workspaceNames(mainPushes)).toEqual(['alpha', 'charlie'])
      expect(workerEnsures).toBe(2)
      expect(workerEvents).toHaveLength(2)
      expect(workspaceNames(secPushes)).toEqual(['beta', 'delta'])

      // A second panel in win-2 gets only its own replay.
      const secPushes2 = await openPanel('p-sec-2', 2)
      await vi.advanceTimersByTimeAsync(0)
      expect(workspaceNames(secPushes2)).toEqual(['delta'])
      expect(workspaceNames(secPushes)).toEqual(['beta', 'delta'])
      expect(workerEvents).toHaveLength(2)

      // Disposing the panel bridge (as PluginService.dispose does) suppresses shutdown emits.
      panelBridge.dispose()
      mainWorkspaceKey = 'a'
      sessionListeners.forEach((fn) => fn())
      await vi.advanceTimersByTimeAsync(150)
      expect(workerEnsures).toBe(2)
      expect(workerEvents).toHaveLength(2)
    } finally {
      stop()
    }
  })

  it('rejects stale in-flight reads, reconciles bounced replays, and never strands a microtask-interleaved replay', async () => {
    vi.useFakeTimers()
    const resolvers: ((value: ActiveWorkspaceContext | null) => void)[] = []
    const sessionListeners = new Set<() => void>()
    const ownershipListeners = new Set<() => void>()
    const targetByWindow = new Map<string, string | null>([['win-2', 'local\0a']])
    const ws = (id: string, displayName: string): ActiveWorkspaceContext => ({
      worktreeId: id,
      identityKey: `wt2:local:${id}`,
      hostId: 'local',
      path: `/repo/${displayName}`,
      branch: `refs/heads/${displayName}`,
      displayName
    })
    const delegate: PluginRuntimeDelegate = {
      resolveActiveWorktreeContext: () =>
        new Promise((resolve) => {
          resolvers.push(resolve)
        }),
      windowKeyForWebContents: (wcId) => (wcId === 2 ? 'win-2' : null),
      windowTargetKey: (wk) => targetByWindow.get(wk) ?? null,
      listTerminals: async () => ({ terminals: [] }),
      sendTerminal: async () => ({ accepted: false }),
      dispatchPluginNotification: async () => ({ delivered: false })
    }
    const bridge = new PluginPanelBridge({
      findApprovedPlugin: () => PANEL_PLUGIN,
      grantedCapabilities: () => ['workspace:read'],
      ensureWorker: async () => {
        throw new Error('unused')
      },
      runningWorker: () => null,
      log: () => () => {},
      runtimeDelegate: () => delegate
    })
    const stop = watchPluginWorkspaceContext({
      delegate,
      events: {
        workersWantWorkspaceChanged: () => false,
        subscribedPanelsByWindow: () => bridge.subscribedPanelsByWindow('workspace.changed'),
        emitToWorkers: () => {},
        emitToWindowPanels: (wk, payload) => {
          bridge.publishEvent('workspace.changed', payload, { windowKey: wk })
        },
        replayWorkspaceChanged: (panelId, payload) => {
          bridge.publishEvent('workspace.changed', payload, { panelId })
        },
        setWorkspaceReplayHandler: (handler) => bridge.setWorkspaceReplayHandler(handler)
      },
      onSessionWritten: (fn) => {
        sessionListeners.add(fn)
        return () => sessionListeners.delete(fn)
      },
      onStateWritten: () => () => {},
      onWindowOwnershipChanged: (fn) => {
        ownershipListeners.add(fn)
        return () => ownershipListeners.delete(fn)
      },
      delayMs: 150
    })

    const openPanel = (
      panelId: string,
      webContentsId: number,
      onPush?: (push: PluginPanelPush) => void
    ) => {
      const pushes: PluginPanelPush[] = []
      bridge.open(
        { id: panelId, surface: 'panel', contributionId: 'notes' },
        PANEL_PLUGIN.pluginKey,
        (push) => {
          pushes.push(push)
          onPush?.(push)
        },
        { webContentsId }
      )
      bridge.subscribe(PANEL_PLUGIN.pluginKey, panelId, 'workspace.changed')
      return pushes
    }

    try {
      // Stale in-flight read discarded on close + switch + re-subscribe.
      const first = openPanel('p-1', 2)
      bridge.close('p-1')
      targetByWindow.set('win-2', 'local\0b')
      ownershipListeners.forEach((fn) => fn())
      const second = openPanel('p-2', 2)
      resolvers.shift()!(ws('a', 'alpha'))
      await vi.advanceTimersByTimeAsync(0)
      resolvers.shift()!(ws('b', 'beta'))
      await vi.advanceTimersByTimeAsync(0)
      expect(workspaceNames(first)).toEqual([])
      expect(workspaceNames(second)).toEqual(['beta'])

      // Delayed replay gets current workspace even when focus returns to last published beta,
      // and a replay queued in a microtask during drain completion is never stranded.
      let latePushes: PluginPanelPush[] = []
      targetByWindow.set('win-2', 'local\0c')
      ownershipListeners.forEach((fn) => fn())
      const newcomer = openPanel('p-3', 2, () => {
        if (latePushes.length === 0) {
          void Promise.resolve().then(() => {
            latePushes = openPanel('p-4', 2)
          })
        }
      })
      targetByWindow.set('win-2', 'local\0b')
      ownershipListeners.forEach((fn) => fn())
      resolvers.shift()!(ws('c', 'charlie'))
      await vi.advanceTimersByTimeAsync(150)
      resolvers.shift()!(ws('b', 'beta'))
      await vi.advanceTimersByTimeAsync(0)
      expect(workspaceNames(second)).toEqual(['beta'])
      expect(workspaceNames(newcomer)).toEqual(['beta'])
      expect(resolvers).toHaveLength(1)
      // An unrelated ownership event for another window must not invalidate win-2's in-flight read.
      ownershipListeners.forEach((fn) => fn())
      resolvers.shift()!(ws('b', 'beta'))
      await vi.advanceTimersByTimeAsync(0)
      expect(workspaceNames(latePushes)).toEqual(['beta'])
      expect(resolvers).toHaveLength(0)

      // Continuous unrelated session writes overlapping every read cannot starve an initial replay.
      const busyPushes = openPanel('p-5', 2)
      for (let attempt = 0; attempt < 3; attempt += 1) {
        sessionListeners.forEach((fn) => fn())
        resolvers.shift()!(ws('b', 'beta'))
        await vi.advanceTimersByTimeAsync(150)
      }
      expect(workspaceNames(busyPushes)).toEqual(['beta'])
    } finally {
      stop()
    }
  })
})
