import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { toRemoteRuntimePtyId } from '../../../../../shared/remote-runtime/remote-runtime-pty-id'
import { workspaceIdentityOf } from '../../../../../shared/window-ownership/window-claims'

vi.mock('../../../../../shared/workspace-layout/layout-owner-switch', () => ({
  ORCA_LAYOUT_OWNER_IS_MAIN: true
}))
import { toWebTerminalSurfaceTabId } from '../../../../../shared/workspace-layout/terminal-surface-id'
import { paneKeyOf } from '../../../../../shared/workspace-layout/workspace-layout-model'
import type {
  PublishedTab,
  PublishedWorkspaceLayout
} from '../../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import {
  isFrameDrawnServerWorkspace,
  isPureClientPartitionFrozenHost,
  resetPureClientPartitionFrozenForTests,
  setFrameDrawnServerWorkspaces,
  setPureClientServerEnvironment
} from '../../web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import {
  indexMirroredTerminalSurfaces,
  resetMirroredTerminalHandlesForTests
} from '../../web-session-tabs-sync/terminal-handles/mirrored-terminal-handle-index'
import {
  pureClientDraftTabKey,
  type PureClientDesktopOverlayPatch
} from '../../../../../shared/workspace-session/pure-client-desktop-overlay'
import { createPureClientDesktopOverlaySync } from './pure-client-desktop-overlay-sync'
import { setWindowOwnershipSnapshot } from '@/lib/workspace/ownership/window-ownership-client'
import { layoutFrameSourceHolds } from '../frames/layout-frame-source-holds'
import { createTestStore } from '../../../store/testing/app-store-test-fixture'
import { mainLayoutFrameSender } from '../testing/main-loaded-layout-frames.test-fixture'
import {
  CAPABLE,
  createFakeLayoutStreams,
  createServerHarness,
  ENV,
  HOST_GROUP,
  LEAF_ID,
  mirrorSnapshot,
  NOW,
  SECOND_LEAF_ID,
  senderSnapshot,
  SERVER_LAYOUT,
  serverLayout,
  serverTerminalTab,
  sessionTabs,
  settle,
  surface,
  WT
} from './testing/server-layout-frames.test-fixture'

type LifecycleMocks = {
  streams: ReturnType<typeof createFakeLayoutStreams> | null
  owners: Map<string, string>
  rpcCalls: { method: string; params: unknown }[]
  resyncCalls: { environmentId: string; worktreeId: string }[]
  pendingApplyResolve: ((result: unknown) => void) | null
  deferLayoutApply: boolean
}

const mocks = vi.hoisted((): LifecycleMocks => ({
  streams: null,
  owners: new Map(),
  rpcCalls: [],
  resyncCalls: [],
  pendingApplyResolve: null,
  deferLayoutApply: false
}))

vi.mock('../frames/runtime-layout-client', () => ({
  subscribeRuntimeLayout: (
    ...args: Parameters<ReturnType<typeof createFakeLayoutStreams>['subscribe']>
  ) => mocks.streams!.subscribe(...args)
}))

vi.mock('../../web-session-tabs-sync/workspace-selection/mirrored-workspace-owner', () => ({
  mirroredRuntimeEnvironmentIdForWorkspace: (_state: unknown, key: string | null | undefined) =>
    key ? (mocks.owners.get(key) ?? null) : null
}))

vi.mock('../../web-session-tabs-sync/frame-drawn/frame-drawn-server-workspaces', () => ({
  resyncMirroredServerWorkspace: async (environmentId: string, worktreeId: string) => {
    mocks.resyncCalls.push({ environmentId, worktreeId })
  }
}))

vi.mock('../../rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: async (_target: unknown, method: string, params: unknown) => {
    mocks.rpcCalls.push({ method, params })
    if (method === 'layout.apply' && mocks.deferLayoutApply) {
      return await new Promise((resolve) => {
        mocks.pendingApplyResolve = resolve
      })
    }
    return { ok: true }
  }
}))

function layoutFor(worktreeId: string, tabs: PublishedTab[]): PublishedWorkspaceLayout {
  return {
    worktreeId,
    groups:
      tabs.length > 0 ? [{ id: `${HOST_GROUP}:${worktreeId}`, tabIds: tabs.map((t) => t.id) }] : [],
    ...(tabs.length > 0
      ? { groupLayout: { type: 'leaf' as const, groupId: `${HOST_GROUP}:${worktreeId}` } }
      : {}),
    tabs,
    editorFiles: [],
    browserTabs: []
  }
}

describe('paired server layout frames lifecycle (C3/C4 edge cases)', () => {
  const harness = createServerHarness(mocks)

  beforeEach(() => {
    vi.stubGlobal('window', { api: {} })
    mocks.streams = createFakeLayoutStreams()
    mocks.owners.clear()
    mocks.rpcCalls.length = 0
    mocks.resyncCalls.length = 0
    setFrameDrawnServerWorkspaces(ENV, new Set())
    setPureClientServerEnvironment(ENV, null)
    resetMirroredTerminalHandlesForTests()
  })

  afterEach(() => {
    harness.uninstallAll()
    setFrameDrawnServerWorkspaces(ENV, new Set())
    setPureClientServerEnvironment(ENV, null)
    resetMirroredTerminalHandlesForTests()
    vi.unstubAllGlobals()
  })

  it('draws a CLI terminal created on an unopened workspace while disconnected after reconnect', async () => {
    const unopenedWs = 'repo::/unopened-worktree'
    const store = harness.mirroredStore()
    mocks.owners.set(unopenedWs, ENV)
    harness.setServers(store, [CAPABLE])
    harness.install(store)

    const initialStream = mocks.streams!.openTo(ENV)
    const sender = mainLayoutFrameSender()
    mocks.streams!.send(initialStream, senderSnapshot(sender, { [WT]: SERVER_LAYOUT }, 1))
    await settle()
    expect(isFrameDrawnServerWorkspace(ENV, WT)).toBe(true)

    // Disconnect the paired desktop from the server.
    initialStream.onStatus({ state: 'lost' })
    harness.setServers(store, [{ ...CAPABLE, disconnected: true }])
    await settle()
    expect(isFrameDrawnServerWorkspace(ENV, WT)).toBe(false)

    // While disconnected, the server creates a CLI terminal in the unopened workspace.
    const cliTab = serverTerminalTab('host-cli-offline', SECOND_LEAF_ID, 'server-pty-cli', NOW + 10)
    const offlineLayout = layoutFor(unopenedWs, [cliTab])

    // Reconnect on a new stream; snapshot carries both workspaces.
    harness.setServers(store, [{ ...CAPABLE, runtimeId: 'runtime-2', disconnected: false }])
    const reconnected = mocks.streams!.openTo(ENV)
    const reconnectSender = mainLayoutFrameSender()
    mocks.streams!.send(
      reconnected,
      senderSnapshot(reconnectSender, { [WT]: SERVER_LAYOUT, [unopenedWs]: offlineLayout }, 1)
    )
    indexMirroredTerminalSurfaces(ENV, {
      ...sessionTabs([surface('host-cli-offline', SECOND_LEAF_ID, 'handle-cli-offline')], 2),
      worktree: unopenedWs
    })
    await settle()

    const webCliTabId = toWebTerminalSurfaceTabId('host-cli-offline')
    expect(isFrameDrawnServerWorkspace(ENV, unopenedWs)).toBe(true)
    expect((store.getState().tabsByWorktree[unopenedWs] ?? []).map((t) => t.id)).toEqual([
      webCliTabId
    ])
    expect(store.getState().terminalLayoutsByTabId[webCliTabId]?.ptyIdsByLeafId).toEqual({
      [SECOND_LEAF_ID]: toRemoteRuntimePtyId('handle-cli-offline', ENV)
    })
  })

  it('clears pane start state and tab records when the server closes a tab mid-start', async () => {
    const store = harness.mirroredStore()
    harness.setServers(store, [CAPABLE])
    harness.install(store)

    const stream = mocks.streams!.openTo(ENV)
    const sender = mainLayoutFrameSender()
    const startingTab: PublishedTab = {
      ...serverTerminalTab('host-starting', SECOND_LEAF_ID, null, NOW + 5),
      terminal: {
        root: { type: 'leaf', leafId: SECOND_LEAF_ID },
        panes: [{ leafId: SECOND_LEAF_ID, status: 'starting' }],
        defaultTitle: 'Terminal 2'
      }
    }
    mocks.streams!.send(
      stream,
      senderSnapshot(
        sender,
        {
          [WT]: serverLayout([
            serverTerminalTab('host-tab-1', LEAF_ID, 'server-pty-1'),
            startingTab
          ])
        },
        1
      )
    )
    await settle()

    const webStartingId = toWebTerminalSurfaceTabId('host-starting')
    const startingPaneKey = paneKeyOf(webStartingId, SECOND_LEAF_ID)
    expect(store.getState().terminalPaneStartsByPaneKey[startingPaneKey]).toEqual({
      status: 'starting'
    })

    // Server closes the tab before its PTY ever binds.
    mocks.streams!.send(stream, sender.records(WT, SERVER_LAYOUT, 2))
    await settle()

    expect((store.getState().tabsByWorktree[WT] ?? []).map((t) => t.id)).toEqual([
      toWebTerminalSurfaceTabId('host-tab-1')
    ])
    expect(store.getState().terminalLayoutsByTabId[webStartingId]).toBeUndefined()
    expect(store.getState().ptyIdsByTabId[webStartingId]).toBeUndefined()
    expect(store.getState().terminalPaneStartsByPaneKey[startingPaneKey]).toBeUndefined()
  })

  it('drops tabs and bindings when a workspace is removed from the server stream', async () => {
    const store = harness.mirroredStore()
    const webTabId = toWebTerminalSurfaceTabId('host-tab-1')
    store.setState({
      ptyIdsByTabId: { [webTabId]: [toRemoteRuntimePtyId('terminal-1', ENV)] },
      localOnlyScrollbackByTabId: { [webTabId]: { [LEAF_ID]: 'output before remove' } }
    })
    harness.setServers(store, [CAPABLE])
    harness.install(store)

    const stream = mocks.streams!.openTo(ENV)
    const sender = mainLayoutFrameSender()
    mocks.streams!.send(stream, senderSnapshot(sender, { [WT]: SERVER_LAYOUT }, 1))
    await settle()

    mocks.streams!.send(stream, { type: 'removed', key: WT })
    await settle()

    expect(store.getState().tabsByWorktree[WT] ?? []).toEqual([])
    expect(store.getState().terminalLayoutsByTabId[webTabId]).toBeUndefined()
    expect(store.getState().ptyIdsByTabId[webTabId]).toBeUndefined()
    expect(store.getState().localOnlyScrollbackByTabId[webTabId]).toBeUndefined()
    // The server took it away: nothing returns to the mirror.
    expect(mocks.resyncCalls).toEqual([])
  })

  it('leaves a removed workspace that another owner now shows untouched', async () => {
    const store = harness.mirroredStore()
    const webTabId = toWebTerminalSurfaceTabId('host-tab-1')
    harness.setServers(store, [CAPABLE])
    harness.install(store)

    const stream = mocks.streams!.openTo(ENV)
    const sender = mainLayoutFrameSender()
    mocks.streams!.send(stream, senderSnapshot(sender, { [WT]: SERVER_LAYOUT }, 1))
    await settle()
    expect((store.getState().tabsByWorktree[WT] ?? []).map((t) => t.id)).toEqual([webTabId])

    mocks.owners.set(WT, 'another-env')
    mocks.streams!.send(stream, { type: 'removed', key: WT })
    await settle()

    expect((store.getState().tabsByWorktree[WT] ?? []).map((t) => t.id)).toEqual([webTabId])
  })

  // A replacement stream inherits the workspaces its predecessor drew; it holds none of them until its snapshot.
  async function replacedStream(store: ReturnType<typeof harness.mirroredStore>) {
    harness.setServers(store, [CAPABLE])
    harness.install(store)
    const first = mocks.streams!.openTo(ENV)
    mocks.streams!.send(first, senderSnapshot(mainLayoutFrameSender(), { [WT]: SERVER_LAYOUT }, 1))
    await settle()
    expect(isFrameDrawnServerWorkspace(ENV, WT)).toBe(true)
    harness.setServers(store, [{ ...CAPABLE, runtimeId: 'runtime-2' }])
    await settle()
    mocks.resyncCalls.length = 0
    return mocks.streams!.openTo(ENV)
  }

  it('returns inherited workspaces to the mirror when a replacement stream stops before its snapshot', async () => {
    const store = harness.mirroredStore()
    const replacement = await replacedStream(store)

    replacement.onStatus({ state: 'refused', code: 'forbidden' })
    await settle()

    expect(mocks.resyncCalls).toEqual([{ environmentId: ENV, worktreeId: WT }])
    expect(isFrameDrawnServerWorkspace(ENV, WT)).toBe(false)
  })

  it("returns an inherited workspace to the mirror when the replacement stream's snapshot omits it", async () => {
    const store = harness.mirroredStore()
    const replacement = await replacedStream(store)

    mocks.streams!.send(replacement, senderSnapshot(mainLayoutFrameSender(), {}, 1))
    await settle()

    expect(mocks.resyncCalls).toEqual([{ environmentId: ENV, worktreeId: WT }])
    expect(isFrameDrawnServerWorkspace(ENV, WT)).toBe(false)
  })

  it('rebinds cleanly when the server closes and recreates a tab with the same id across separate frames', async () => {
    const store = harness.mirroredStore()
    const webTabId = toWebTerminalSurfaceTabId('host-tab-1')
    store.setState({
      ptyIdsByTabId: { [webTabId]: [toRemoteRuntimePtyId('terminal-1', ENV)] },
      localOnlyScrollbackByTabId: { [webTabId]: { [LEAF_ID]: 'old output' } }
    })
    harness.setServers(store, [CAPABLE])
    harness.install(store)

    const stream = mocks.streams!.openTo(ENV)
    const sender = mainLayoutFrameSender()
    mocks.streams!.send(stream, senderSnapshot(sender, { [WT]: SERVER_LAYOUT }, 1))
    await settle()

    // Frame 1: server closes host-tab-1.
    mocks.streams!.send(stream, sender.records(WT, serverLayout([]), 2))
    await settle()
    expect(store.getState().tabsByWorktree[WT] ?? []).toEqual([])
    expect(store.getState().ptyIdsByTabId[webTabId]).toBeUndefined()
    expect(store.getState().localOnlyScrollbackByTabId[webTabId]).toBeUndefined()

    // Frame 2: server recreates host-tab-1 with a new leaf and new PTY handle.
    const recreated = serverLayout([
      serverTerminalTab('host-tab-1', SECOND_LEAF_ID, 'server-pty-2', NOW + 100)
    ])
    indexMirroredTerminalSurfaces(
      ENV,
      sessionTabs([surface('host-tab-1', SECOND_LEAF_ID, 'terminal-2')], 2)
    )
    mocks.streams!.send(stream, sender.records(WT, recreated, 3))
    await settle()

    expect((store.getState().tabsByWorktree[WT] ?? []).map((t) => t.id)).toEqual([webTabId])
    expect(store.getState().terminalLayoutsByTabId[webTabId]?.ptyIdsByLeafId).toEqual({
      [SECOND_LEAF_ID]: toRemoteRuntimePtyId('terminal-2', ENV)
    })
    expect(store.getState().ptyIdsByTabId[webTabId] ?? []).not.toContain(
      toRemoteRuntimePtyId('terminal-1', ENV)
    )
    expect(store.getState().localOnlyScrollbackByTabId[webTabId]).toBeUndefined()
  })

  it('drops stale binding and scrollback when the server closes and recreates the same tab id while disconnected', async () => {
    const store = harness.mirroredStore()
    const webTabId = toWebTerminalSurfaceTabId('host-tab-1')
    const oldRemotePty = toRemoteRuntimePtyId('terminal-1', ENV)
    const newRemotePty = toRemoteRuntimePtyId('terminal-2', ENV)
    store.setState({
      ptyIdsByTabId: { [webTabId]: [oldRemotePty] },
      localOnlyScrollbackByTabId: { [webTabId]: { [LEAF_ID]: 'stale pre-disconnect output' } }
    })
    harness.setServers(store, [CAPABLE])
    harness.install(store)

    const initialStream = mocks.streams!.openTo(ENV)
    const sender = mainLayoutFrameSender()
    mocks.streams!.send(initialStream, senderSnapshot(sender, { [WT]: SERVER_LAYOUT }, 1))
    await settle()

    // Disconnect; while away, server closes host-tab-1 and recreates host-tab-1 with a new leaf/PTY.
    initialStream.onStatus({ state: 'lost' })
    harness.setServers(store, [{ ...CAPABLE, disconnected: true }])
    await settle()

    const recreated = serverLayout([
      serverTerminalTab('host-tab-1', SECOND_LEAF_ID, 'server-pty-2', NOW + 100)
    ])
    indexMirroredTerminalSurfaces(
      ENV,
      sessionTabs([surface('host-tab-1', SECOND_LEAF_ID, 'terminal-2')], 2)
    )
    harness.setServers(store, [{ ...CAPABLE, runtimeId: 'runtime-2', disconnected: false }])
    const reconnected = mocks.streams!.openTo(ENV)
    const reconnectSender = mainLayoutFrameSender()
    mocks.streams!.send(reconnected, senderSnapshot(reconnectSender, { [WT]: recreated }, 1))
    await settle()

    expect(store.getState().terminalLayoutsByTabId[webTabId]?.ptyIdsByLeafId).toEqual({
      [SECOND_LEAF_ID]: newRemotePty
    })
    expect(store.getState().ptyIdsByTabId[webTabId] ?? []).not.toContain(oldRemotePty)
    expect(store.getState().localOnlyScrollbackByTabId[webTabId]?.[LEAF_ID]).toBeUndefined()
    expect(store.getState().tabsByWorktree[WT]?.find((t) => t.id === webTabId)?.ptyId).not.toBe(
      oldRemotePty
    )
  })

  it('keeps startup and single-workspace frame apply reasonable at 200 workspaces and starts nothing in unopened ones', async () => {
    const WORKSPACE_COUNT = 200
    const store = createTestStore()
    const layouts: Record<string, PublishedWorkspaceLayout> = {}

    for (let i = 0; i < WORKSPACE_COUNT; i += 1) {
      const ws = `repo::/ws-${i}`
      mocks.owners.set(ws, ENV)
      const tabA = serverTerminalTab(
        `host-tab-${i}-a`,
        `00000000-0000-4000-8000-${String(i * 2).padStart(12, '0')}`,
        `pty-${i}-a`,
        NOW + i
      )
      const tabB = serverTerminalTab(
        `host-tab-${i}-b`,
        `00000000-0000-4000-8000-${String(i * 2 + 1).padStart(12, '0')}`,
        `pty-${i}-b`,
        NOW + i + 1
      )
      layouts[ws] = layoutFor(ws, [tabA, tabB])
    }

    // Only workspace 0 has been visited; workspaces 1..199 are unopened.
    mirrorSnapshot(store, ENV, {
      ...sessionTabs(
        [surface('host-tab-0-a', '00000000-0000-4000-8000-000000000000', 'handle-0-a')],
        1
      ),
      worktree: 'repo::/ws-0'
    })
    store.setState({ activeWorktreeId: 'repo::/ws-0' })

    harness.setServers(store, [CAPABLE])
    harness.install(store)

    const stream = mocks.streams!.openTo(ENV)
    const sender = mainLayoutFrameSender()

    const startupStart = performance.now()
    mocks.streams!.send(stream, senderSnapshot(sender, layouts, 1))
    await settle()
    const startupMs = performance.now() - startupStart

    // Steady-state single-workspace frame update in an unopened workspace.
    const targetWs = 'repo::/ws-199'
    const extraTab = serverTerminalTab(
      'host-tab-199-c',
      '00000000-0000-4000-8000-000000009999',
      'pty-199-c',
      NOW + 999
    )
    const updatedLayout = layoutFor(targetWs, [...layouts[targetWs]!.tabs, extraTab])
    const applyStart = performance.now()
    mocks.streams!.send(stream, sender.records(targetWs, updatedLayout, 2))
    await settle()
    const frameApplyMs = performance.now() - applyStart

    // Every unopened workspace has its tabs drawn, with zero live starts/spawns.
    const state = store.getState()
    expect((state.tabsByWorktree[targetWs] ?? []).map((t) => t.id)).toContain(
      toWebTerminalSurfaceTabId('host-tab-199-c')
    )
    for (let i = 1; i < WORKSPACE_COUNT; i += 1) {
      const ws = `repo::/ws-${i}`
      const tabs = state.tabsByWorktree[ws] ?? []
      expect(tabs.length).toBeGreaterThanOrEqual(2)
      for (const t of tabs) {
        expect(t.ptyId, `unopened workspace ${ws} tab ${t.id} must stay unbound`).toBeNull()
        expect(
          state.ptyIdsByTabId[t.id],
          `unopened workspace ${ws} tab ${t.id} must have no live PTY binding`
        ).toBeUndefined()
        expect(state.pendingStartupByTabId[t.id]).toBeUndefined()
      }
    }
    const unexpectedStartRpcs = mocks.rpcCalls.filter(
      (call) => call.method.startsWith('terminal.') || call.method.startsWith('session.tabs.create')
    )
    expect(unexpectedStartRpcs).toEqual([])

    // Guard against O(N^2) blowups in startup snapshot apply and single-workspace frame apply.
    expect(startupMs, `200-workspace startup took ${startupMs.toFixed(1)}ms`).toBeLessThan(2_000)
    expect(
      frameApplyMs,
      `single-workspace frame apply at 200 workspaces took ${frameApplyMs.toFixed(1)}ms`
    ).toBeLessThan(100)
  })

  it('uses desktop-main fanout, frame terminalHandles, viewId reports, no handBack on transient disconnect, and clean fallback on capability drop for layout.remoteClient.v1 servers', async () => {
    const store = harness.mirroredStore()
    harness.setServers(store, [{ ...CAPABLE, remoteClient: true }])
    harness.install(store)

    const stream = mocks.streams!.openTo(ENV)
    expect(stream.target).toEqual({ kind: 'local' })
    expect(stream.params).toEqual({ environmentId: ENV })

    const sender = mainLayoutFrameSender()
    const withHandle = serverLayout([
      {
        ...serverTerminalTab('host-tab-1', LEAF_ID, 'server-pty-1'),
        terminal: {
          root: { type: 'leaf', leafId: LEAF_ID },
          panes: [{ leafId: LEAF_ID, ptyId: 'server-pty-1', terminalHandle: 'frame-handle-1' }]
        }
      }
    ])
    mocks.streams!.send(stream, senderSnapshot(sender, { [WT]: withHandle }, 1))
    await settle()

    const webTabId = toWebTerminalSurfaceTabId('host-tab-1')
    expect(isFrameDrawnServerWorkspace(ENV, WT)).toBe(true)
    expect(store.getState().terminalLayoutsByTabId[webTabId]?.ptyIdsByLeafId).toEqual({
      [LEAF_ID]: toRemoteRuntimePtyId('frame-handle-1', ENV)
    })
    // Desktop-main fanned-out paired streams still treat frames as remote: bindsRows=true & hidesHosted='desktopOnly'.
    expect(store.getState().ptyIdsByTabId[webTabId]).toEqual([
      toRemoteRuntimePtyId('frame-handle-1', ENV)
    ])
    const holds = layoutFrameSourceHolds(
      {
        target: { kind: 'local' },
        subscribeParams: { environmentId: ENV },
        owns: () => () => true,
        draws: () => () => true
      },
      new Map()
    )
    expect(holds.bindsRows).toBe(true)
    expect(holds.hidesHosted).toBe('desktopOnly')

    // Brand-new empty workspaces owned by this window are NOT blocked (initial terminal seeder must still run),
    // while workspaces owned by another window ARE blocked from mirror resurrection.
    expect(isFrameDrawnServerWorkspace(ENV, 'wt-empty')).toBe(false)
    const popoutWsKey = workspaceIdentityOf(toRuntimeExecutionHostId(ENV), 'wt-popped-out')
    setWindowOwnershipSnapshot({
      claims: [],
      ownerByWorkspace: { [popoutWsKey]: 'win-popout' }
    })
    expect(isFrameDrawnServerWorkspace(ENV, 'wt-popped-out')).toBe(true)
    expect(isFrameDrawnServerWorkspace(ENV, 'wt-empty')).toBe(false)
    setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} })

    // layout.reportView includes viewId (default 'main') and liveViewIds on refresh.
    const viewCalls = mocks.rpcCalls.filter((call) => call.method === 'layout.reportView')
    expect(viewCalls.length).toBeGreaterThan(0)
    expect(viewCalls[0]?.params).toMatchObject({
      viewId: 'main',
      refresh: true,
      liveViewIds: ['main']
    })

    // Transient disconnect does NOT call handBack() or resyncMirroredServerWorkspace.
    stream.onStatus({ state: 'lost' })
    await settle()
    expect(mocks.resyncCalls).toEqual([])
    expect(isFrameDrawnServerWorkspace(ENV, WT)).toBe(true)
    // Pure-client freeze stays active across transient disconnects, and lifts on downgrade.
    expect(isPureClientPartitionFrozenHost(toRuntimeExecutionHostId(ENV))).toBe(true)

    // Server downgrade (drops capabilities) closes stream, sends closed: true view cleanup, and returns to mirror.
    harness.setServers(store, [{ ...CAPABLE, capable: false, remoteClient: false }])
    await settle()
    expect(mocks.resyncCalls).toEqual([{ environmentId: ENV, worktreeId: WT }])
    expect(isFrameDrawnServerWorkspace(ENV, WT)).toBe(false)
    expect(isPureClientPartitionFrozenHost(toRuntimeExecutionHostId(ENV))).toBe(false)
    expect(
      mocks.rpcCalls.some(
        (call) =>
          call.method === 'layout.reportView' &&
          typeof call.params === 'object' &&
          call.params !== null &&
          'closed' in call.params &&
          call.params.closed === true
      )
    ).toBe(true)
  })

  it('reopens a refused pure-client stream once a server upgrade changes runtimeId (R2-2)', async () => {
    const store = harness.mirroredStore()
    harness.setServers(store, [{ ...CAPABLE, remoteClient: true, runtimeId: 'runtime-1' }])
    harness.install(store)

    const initial = mocks.streams!.openTo(ENV)
    const sender1 = mainLayoutFrameSender()
    mocks.streams!.send(initial, senderSnapshot(sender1, { [WT]: SERVER_LAYOUT }, 1))
    await settle()
    expect(isFrameDrawnServerWorkspace(ENV, WT)).toBe(true)

    // Refusal hands back to the mirror; repeated status ticks with the same runtimeId must NOT reopen.
    expect(isPureClientPartitionFrozenHost(toRuntimeExecutionHostId(ENV))).toBe(true)
    initial.onStatus({ state: 'refused', code: 'method_not_found' })
    await settle()
    expect(isFrameDrawnServerWorkspace(ENV, WT)).toBe(false)
    expect(isPureClientPartitionFrozenHost(toRuntimeExecutionHostId(ENV))).toBe(false)
    const countAfterRefusal = mocks.streams!.all.length
    harness.setServers(store, [{ ...CAPABLE, remoteClient: true, runtimeId: 'runtime-1' }])
    await settle()
    expect(mocks.streams!.all).toHaveLength(countAfterRefusal)

    // Server upgrade changes runtimeId -> desktop main clears refusal and window reopens pure-client stream.
    harness.setServers(store, [{ ...CAPABLE, remoteClient: true, runtimeId: 'runtime-2' }])
    await settle()
    expect(mocks.streams!.all).toHaveLength(countAfterRefusal + 1)
    const reopened = mocks.streams!.openTo(ENV)
    expect(reopened).not.toBe(initial)
    expect(reopened.target).toEqual({ kind: 'local' })
    expect(reopened.params).toEqual({ environmentId: ENV })
    const sender2 = mainLayoutFrameSender()
    mocks.streams!.send(reopened, senderSnapshot(sender2, { [WT]: SERVER_LAYOUT }, 1))
    await settle()
    expect(isFrameDrawnServerWorkspace(ENV, WT)).toBe(true)
    expect(isPureClientPartitionFrozenHost(toRuntimeExecutionHostId(ENV))).toBe(true)
    resetPureClientPartitionFrozenForTests()
  })

  it('S2: never freezes runtime:* while editor handover is still pending, then freezes once handover settles', async () => {
    const store = harness.mirroredStore()
    const frozenCalls: [string, boolean][] = []
    const prevWindow = globalThis.window
    const stubWindow = {
      ...prevWindow,
      api: {
        ...prevWindow?.api,
        session: {
          ...prevWindow?.api?.session,
          setPureClientFrozen: async (envId: string, frozen: boolean) => {
            frozenCalls.push([envId, frozen])
          }
        }
      }
    }
    vi.stubGlobal('window', stubWindow)
    // Seed a restored un-handed-over local edit tab so createServerEditorHandover holds WT pending.
    const unhandedFileId = `${ENV}::${WT}::/srv/wt/unhanded.ts`
    const unhandedTabId = 'tab-editor-unhanded'
    store.setState({
      openFiles: [
        {
          id: unhandedFileId,
          filePath: '/srv/wt/unhanded.ts',
          relativePath: 'unhanded.ts',
          worktreeId: WT,
          language: 'typescript',
          isDirty: false,
          mode: 'edit',
          runtimeEnvironmentId: ENV
        }
      ],
      unifiedTabsByWorktree: {
        [WT]: [
          ...(store.getState().unifiedTabsByWorktree[WT] ?? []),
          {
            id: unhandedTabId,
            entityId: unhandedFileId,
            groupId: HOST_GROUP,
            worktreeId: WT,
            contentType: 'editor',
            label: 'unhanded.ts',
            customLabel: null,
            color: null,
            sortOrder: 9,
            isPinned: false,
            isPreview: false,
            createdAt: NOW
          }
        ]
      },
      groupsByWorktree: {
        [WT]: [
          {
            id: HOST_GROUP,
            worktreeId: WT,
            activeTabId: unhandedTabId,
            tabOrder: [unhandedTabId],
            recentTabIds: [unhandedTabId]
          }
        ]
      }
    })
    mocks.deferLayoutApply = true
    mocks.pendingApplyResolve = null
    try {
      harness.setServers(store, [{ ...CAPABLE, remoteClient: true, runtimeId: 'runtime-h1' }])
      harness.install(store)
      const stream = mocks.streams!.openTo(ENV)
      const sender = mainLayoutFrameSender()
      mocks.streams!.send(stream, senderSnapshot(sender, { [WT]: SERVER_LAYOUT }, 1))
      await settle()

      // Handover is still in flight -> must NOT freeze!
      expect(mocks.pendingApplyResolve).not.toBeNull()
      expect(isPureClientPartitionFrozenHost(toRuntimeExecutionHostId(ENV))).toBe(false)
      expect(frozenCalls).toEqual([])

      // Handover completes -> freeze now settles.
      const resolveHandover = mocks.pendingApplyResolve!
      mocks.pendingApplyResolve = null
      mocks.deferLayoutApply = false
      resolveHandover({ ok: true, result: { ok: true, applied: true } })
      await settle()

      expect(isPureClientPartitionFrozenHost(toRuntimeExecutionHostId(ENV))).toBe(true)
      expect(frozenCalls).toEqual([[ENV, true]])
    } finally {
      mocks.deferLayoutApply = false
      mocks.pendingApplyResolve = null
      vi.unstubAllGlobals()
      resetPureClientPartitionFrozenForTests()
    }
  })

  it('S3: debounces typing keystrokes and sends only the changed tab delta (flushing on dispose)', () => {
    vi.useFakeTimers()
    try {
      const store = harness.mirroredStore()
      const sent: { envId: string; patch: PureClientDesktopOverlayPatch }[] = []
      const sync = createPureClientDesktopOverlaySync(ENV, {
        debounceMs: 500,
        sendPatch: (envId, patch) => sent.push({ envId, patch })
      })
      const fileA = {
        id: 'f-a',
        filePath: '/srv/wt/a.ts',
        relativePath: 'a.ts',
        worktreeId: WT,
        language: 'typescript',
        isDirty: true,
        mode: 'edit' as const,
        runtimeEnvironmentId: ENV
      }
      const fileB = {
        id: 'f-b',
        filePath: '/srv/wt/b.ts',
        relativePath: 'b.ts',
        worktreeId: WT,
        language: 'typescript',
        isDirty: true,
        mode: 'edit' as const,
        runtimeEnvironmentId: ENV
      }
      const keyA = pureClientDraftTabKey(WT, fileA.filePath)
      const keyB = pureClientDraftTabKey(WT, fileB.filePath)

      store.setState({
        openFiles: [fileA, fileB],
        editorDrafts: { 'f-a': 'initial A', 'f-b': 'initial B' }
      })
      sync.sync(store.getState(), true)
      expect(sent).toHaveLength(1)
      expect(Object.keys(sent[0]!.patch.draftsSet ?? {}).sort()).toEqual([keyA, keyB].sort())
      sent.length = 0

      // 20 rapid keystrokes in fileA -> 0 IPC calls during typing!
      for (let i = 1; i <= 20; i += 1) {
        store.setState({
          editorDrafts: { ...store.getState().editorDrafts, 'f-a': `typing A ${i}` }
        })
        sync.sync(store.getState())
        vi.advanceTimersByTime(50)
      }
      expect(sent).toHaveLength(0)

      // After typing pauses -> 1 coalesced IPC containing ONLY fileA (never fileB).
      vi.advanceTimersByTime(500)
      expect(sent).toHaveLength(1)
      expect(Object.keys(sent[0]!.patch.draftsSet ?? {})).toEqual([keyA])
      expect(sent[0]!.patch.draftsSet?.[keyA]?.dirtyDraftContent).toBe('typing A 20')
      sent.length = 0

      // Saving fileA removes ONLY keyA, leaving fileB untouched.
      store.getState().markFileDirty('f-a', false)
      sync.sync(store.getState())
      vi.advanceTimersByTime(500)
      expect(sent).toHaveLength(1)
      expect(sent[0]!.patch.draftsRemove).toEqual([keyA])
      expect(sent[0]!.patch.draftsSet).toBeUndefined()
      sent.length = 0

      // Unflushed edit to fileB before quit flushes immediately on dispose(state).
      store.setState({
        editorDrafts: { ...store.getState().editorDrafts, 'f-b': 'edited B before quit' }
      })
      sync.sync(store.getState())
      expect(sent).toHaveLength(0)
      sync.dispose(store.getState())
      expect(sent).toHaveLength(1)
      expect(Object.keys(sent[0]!.patch.draftsSet ?? {})).toEqual([keyB])
      expect(sent[0]!.patch.draftsSet?.[keyB]?.dirtyDraftContent).toBe('edited B before quit')
    } finally {
      vi.useRealTimers()
    }
  })
})
