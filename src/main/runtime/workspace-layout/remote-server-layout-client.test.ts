import { describe, expect, it, vi } from 'vitest'
import { toRemoteRuntimePtyId } from '../../../shared/remote-runtime/remote-runtime-pty-id'
import type { RuntimeHostStatusSnapshot } from '../../../shared/remote-runtime/host-status/runtime-host-status'
import { toRuntimeExecutionHostId } from '../../../shared/execution-host/execution-host'
import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf,
  type WorkspaceIdentity
} from '../../../shared/window-ownership/window-claims'
import type { WorkspaceShare } from '../../../shared/window-ownership/window-group-claims'
import {
  LAYOUT_INTENTS_RUNTIME_CAPABILITY,
  LAYOUT_REMOTE_CLIENT_CAPABILITY
} from '../../../shared/workspace-layout/published-layout/layout-intents-capability'
import type { PublishedWorkspaceLayout } from '../../../shared/workspace-layout/published-layout/workspace-layout-published'
import {
  diffPublishedLayouts,
  indexPublishedLayout
} from '../../../shared/workspace-layout/published-layout/workspace-layout-records'
import type {
  WorkspaceLayoutChangeFrame,
  WorkspaceLayoutStreamFrame
} from '../../../shared/workspace-layout/published-layout/workspace-layout-stream-frames'
import { toWebTerminalSurfaceTabId } from '../../../shared/workspace-layout/terminal-surface-id'
import type { LayoutApplyReply } from '../../../shared/workspace-layout/workspace-layout-command-types'
import { splitWorkspaceLayoutPort } from '../window-ownership/runtime-split-workspace-layout'
import { WindowOwnershipService } from '../window-ownership/window-ownership'
import {
  RemoteServerLayoutCache,
  verifyRemoteServerLayoutCacheOracle
} from './remote-server-layout-cache'
import {
  RemoteServerLayoutManager,
  type RemoteLayoutUpstreamCallbacks,
  type RemoteServerLayoutTransport
} from './remote-server-layout-client'

vi.mock('../../../shared/workspace-layout/layout-owner-switch', () => ({
  ORCA_LAYOUT_OWNER_IS_MAIN: true
}))

const ENV = 'env-remote-1'
const HOST_ID = toRuntimeExecutionHostId(ENV)
const WS_A = 'repo::/ws-a'
const WS_B = 'repo::/ws-b'
const LEAF_1 = '11111111-1111-4111-8111-111111111111'
const LEAF_2 = '22222222-2222-4222-8222-222222222222'

function makeLayout(
  worktreeId: string,
  groups: { id: string; tabIds: string[] }[],
  tabs: PublishedWorkspaceLayout['tabs']
): PublishedWorkspaceLayout {
  return {
    worktreeId,
    groups,
    tabs,
    editorFiles: [],
    browserTabs: []
  }
}

function terminalTab(
  id: string,
  leafId: string,
  opts: { ptyId?: string; terminalHandle?: string; title?: string } = {}
): PublishedWorkspaceLayout['tabs'][number] {
  return {
    id,
    kind: 'terminal',
    entityId: id,
    executionHostId: 'local',
    createdAt: 1,
    customTitle: opts.title ?? null,
    color: null,
    terminal: {
      root: { type: 'leaf', leafId },
      panes: [
        {
          leafId,
          ...(opts.ptyId ? { ptyId: opts.ptyId } : {}),
          ...(opts.terminalHandle ? { terminalHandle: opts.terminalHandle } : {})
        }
      ]
    }
  }
}

function statusSnapshot(
  overrides: Partial<RuntimeHostStatusSnapshot> & {
    capabilities?: readonly string[]
  } = {}
): RuntimeHostStatusSnapshot {
  const {
    capabilities = [LAYOUT_INTENTS_RUNTIME_CAPABILITY, LAYOUT_REMOTE_CLIENT_CAPABILITY],
    ...rest
  } = overrides
  return {
    environmentId: ENV,
    pairingRevision: 1,
    sequence: 1,
    checkedAt: 1,
    verification: 'verified',
    transport: 'ready',
    status: {
      runtimeId: 'rt-1',
      rendererGraphEpoch: 0,
      graphStatus: 'ready',
      authoritativeWindowId: null,
      liveTabCount: 0,
      liveLeafCount: 0,
      capabilities: [...capabilities]
    },
    ...rest
  }
}

describe('RemoteServerLayoutCache state machine and full-recompute oracle', () => {
  it('applies snapshots, gapless records, same-epoch reconnect diffs, new-epoch resets, disconnect preservation, and offline last-seen seeding', () => {
    const cache = new RemoteServerLayoutCache(ENV)
    const appliedFrames: WorkspaceLayoutChangeFrame[] = []

    const wsA1 = makeLayout(
      WS_A,
      [{ id: 'g-1', tabIds: ['tab-1'] }],
      [terminalTab('tab-1', LEAF_1, { ptyId: 'pty-1', terminalHandle: 'h-1', title: 'Shell 1' })]
    )
    const wsB1 = makeLayout(
      WS_B,
      [{ id: 'g-b', tabIds: ['tab-b'] }],
      [terminalTab('tab-b', LEAF_2, { ptyId: 'pty-b', terminalHandle: 'h-b' })]
    )

    // Offline last-seen seeding strips live PTYs/handles and never feeds splitWorkspaceLayoutPort.
    cache.seedLastSeenSnapshot([{ key: WS_A, layout: wsA1 }])
    expect(cache.lastSeenOnly).toBe(true)
    expect(cache.desktopLayout(WS_A)).toBeUndefined()
    expect(cache.get(WS_A)?.tabs[0]?.terminal?.panes[0]).toEqual({ leafId: LEAF_1 })

    // 1. First live snapshot atomically replaces offline last-seen copy.
    const snap1: WorkspaceLayoutChangeFrame = {
      type: 'snapshot',
      epoch: 'epoch-1',
      seq: 1,
      workspaces: [
        { key: WS_A, layout: wsA1 },
        { key: WS_B, layout: wsB1 }
      ]
    }
    expect(cache.applyFrame(snap1).kind).toBe('reset')
    appliedFrames.push(snap1)
    expect(cache.lastSeenOnly).toBe(false)
    expect(cache.hadLiveSnapshot).toBe(true)
    verifyRemoteServerLayoutCacheOracle(cache, appliedFrames)

    // Desktop-translated layout maps terminal tab IDs and binds terminalHandle directly.
    const desktopA = cache.desktopLayout(WS_A)!
    expect(desktopA.layout.tabs[0]?.id).toBe(toWebTerminalSurfaceTabId('tab-1'))
    expect(desktopA.layout.leaves?.[LEAF_1]?.ptyId).toBe(toRemoteRuntimePtyId('h-1', ENV))
    expect(cache.serverTabId(WS_A, toWebTerminalSurfaceTabId('tab-1'))).toBe('tab-1')

    // 2. Gapless records frame updates handle.
    const wsA2 = makeLayout(
      WS_A,
      [{ id: 'g-1', tabIds: ['tab-1'] }],
      [terminalTab('tab-1', LEAF_1, { ptyId: 'pty-1', terminalHandle: 'h-2', title: 'Shell 1' })]
    )
    const diff12 = diffPublishedLayouts(
      WS_A,
      indexPublishedLayout(wsA1),
      indexPublishedLayout(wsA2),
      wsA2
    )!
    const rec2: WorkspaceLayoutChangeFrame = {
      type: 'records',
      epoch: 'epoch-1',
      seq: 2,
      workspaces: [diff12]
    }
    expect(cache.applyFrame(rec2).kind).toBe('records')
    appliedFrames.push(rec2)
    verifyRemoteServerLayoutCacheOracle(cache, appliedFrames)

    // 3. Sequence gap returns resync without mutating cache.
    const gapFrame: WorkspaceLayoutChangeFrame = {
      type: 'records',
      epoch: 'epoch-1',
      seq: 4,
      workspaces: [{ key: WS_B, change: 'removed' }]
    }
    expect(cache.applyFrame(gapFrame).kind).toBe('resync')
    expect(cache.get(WS_B)).toBeDefined()
    verifyRemoteServerLayoutCacheOracle(cache, appliedFrames)

    // 4. Transient disconnect preserves read-only cached layouts (never wipes tabs).
    cache.markReconnecting()
    expect(cache.status).toBe('reconnecting')
    expect(cache.get(WS_A)).toBeDefined()
    expect(cache.get(WS_B)).toBeDefined()

    // 5. Reconnect to SAME epoch diffs against cache (WS_A unchanged, WS_B removed).
    const reconnectSnap: WorkspaceLayoutChangeFrame = {
      type: 'snapshot',
      epoch: 'epoch-1',
      seq: 5,
      workspaces: [{ key: WS_A, layout: wsA2 }]
    }
    const reconnectResult = cache.applyFrame(reconnectSnap)
    expect(reconnectResult).toEqual({
      kind: 'records',
      epoch: 'epoch-1',
      seq: 5,
      workspaces: [{ key: WS_B, change: 'removed' }]
    })
    appliedFrames.push(reconnectSnap)
    verifyRemoteServerLayoutCacheOracle(cache, appliedFrames)

    // 6. Server restart (NEW epoch) atomically replaces without leaking stale workspaces.
    const wsARestarted = makeLayout(
      WS_A,
      [{ id: 'g-1', tabIds: ['tab-1'] }],
      [terminalTab('tab-1', LEAF_1, { ptyId: 'pty-9', terminalHandle: 'h-9', title: 'Shell 1' })]
    )
    const restartSnap: WorkspaceLayoutChangeFrame = {
      type: 'snapshot',
      epoch: 'epoch-2',
      seq: 1,
      workspaces: [{ key: WS_A, layout: wsARestarted }]
    }
    expect(cache.applyFrame(restartSnap).kind).toBe('reset')
    appliedFrames.push(restartSnap)
    expect(cache.epoch).toBe('epoch-2')
    expect(cache.desktopLayout(WS_A)?.layout.leaves?.[LEAF_1]?.ptyId).toBe(
      toRemoteRuntimePtyId('h-9', ENV)
    )
    verifyRemoteServerLayoutCacheOracle(cache, appliedFrames)

    // Exported last-seen snapshot strips live bindings.
    const exported = cache.exportLastSeenSnapshot()
    expect(exported[0]?.layout.tabs[0]?.terminal?.panes[0]).toEqual({ leafId: LEAF_1 })
  })
})

describe('RemoteServerLayoutManager multi-window fanout and ownership port', () => {
  it('opens 1 upstream stream for N windows, filters shares, keeps satellite windows silent, backs splitWorkspaceLayoutPort without disk reads, and handles disconnect/downgrade', async () => {
    const statusListeners = new Set<(snapshot: RuntimeHostStatusSnapshot) => void>()
    let currentStatus = statusSnapshot()
    const upstreamOpens: { callbacks: RemoteLayoutUpstreamCallbacks; closed: boolean }[] = []
    const appliedServerCommands: unknown[] = []

    const transport: RemoteServerLayoutTransport = {
      getInitialStatuses: () => [currentStatus],
      getStatus: (id) => (id === ENV ? currentStatus : null),
      onStatusChanged: (listener) => {
        statusListeners.add(listener)
        return () => statusListeners.delete(listener)
      },
      subscribeLayout: async (_envId, callbacks) => {
        const opened = { callbacks, closed: false }
        upstreamOpens.push(opened)
        return {
          close: () => {
            opened.closed = true
          }
        }
      },
      applyLayout: async (_envId, command) => {
        appliedServerCommands.push(command)
        const reply: LayoutApplyReply = {
          ok: true,
          result: { groupId: 'g-pop' },
          frameSeq: 2
        }
        // Server emits seq 2 carrying the newly split group before/alongside reply.
        const updated = makeLayout(
          WS_A,
          [
            { id: 'g-1', tabIds: ['tab-1'] },
            { id: 'g-pop', tabIds: ['tab-2'] }
          ],
          [
            terminalTab('tab-1', LEAF_1, { ptyId: 'pty-1', terminalHandle: 'h-1', title: 'One' }),
            terminalTab('tab-2', LEAF_2, { ptyId: 'pty-2', terminalHandle: 'h-2', title: 'Two' })
          ]
        )
        upstreamOpens.at(-1)?.callbacks.onResponse({
          id: 'sub',
          ok: true,
          result: {
            type: 'records',
            epoch: 'ep-1',
            seq: 2,
            workspaces: [{ key: WS_A, change: 'layout', layout: updated }]
          },
          _meta: { runtimeId: 'rt-1' }
        })
        return reply
      }
    }

    const wsAId = workspaceIdentityOf(HOST_ID, WS_A)
    const wsBId = workspaceIdentityOf(HOST_ID, WS_B)
    const shares = new Map<string, WorkspaceShare>([
      [`${MAIN_WINDOW_KEY}|${wsAId}`, { kind: 'all' }],
      [`${MAIN_WINDOW_KEY}|${wsBId}`, { kind: 'none' }],
      [`win-pop|${wsAId}`, { kind: 'none' }],
      [`win-pop|${wsBId}`, { kind: 'all' }],
      [`win-local-only|${wsAId}`, { kind: 'none' }],
      [`win-local-only|${wsBId}`, { kind: 'none' }]
    ])

    const manager = new RemoteServerLayoutManager(
      (windowKey, ws: WorkspaceIdentity) => shares.get(`${windowKey}|${ws}`) ?? { kind: 'none' }
    )
    const detach = manager.attachTransport(transport)

    const mainFrames: WorkspaceLayoutStreamFrame[] = []
    const popFrames: WorkspaceLayoutStreamFrame[] = []
    const satelliteFrames: WorkspaceLayoutStreamFrame[] = []

    const subMain = manager.subscribeForWindow({
      environmentId: ENV,
      subscriptionId: 'sub-main',
      windowKey: MAIN_WINDOW_KEY,
      emit: (frame) => mainFrames.push(frame)
    })
    const subPop = manager.subscribeForWindow({
      environmentId: ENV,
      subscriptionId: 'sub-pop',
      windowKey: 'win-pop',
      emit: (frame) => popFrames.push(frame)
    })
    const subSat = manager.subscribeForWindow({
      environmentId: ENV,
      subscriptionId: 'sub-sat',
      windowKey: 'win-local-only',
      emit: (frame) => satelliteFrames.push(frame)
    })

    // 3 windows subscribed -> exactly 1 upstream stream opened on the server!
    expect(upstreamOpens).toHaveLength(1)

    const initialA = makeLayout(
      WS_A,
      [{ id: 'g-1', tabIds: ['tab-1', 'tab-2'] }],
      [
        terminalTab('tab-1', LEAF_1, { ptyId: 'pty-1', terminalHandle: 'h-1', title: 'One' }),
        terminalTab('tab-2', LEAF_2, { ptyId: 'pty-2', terminalHandle: 'h-2', title: 'Two' })
      ]
    )
    const initialB = makeLayout(
      WS_B,
      [{ id: 'g-b', tabIds: ['tab-b'] }],
      [terminalTab('tab-b', LEAF_1, { ptyId: 'pty-b', terminalHandle: 'h-b', title: 'Bee' })]
    )
    upstreamOpens[0]!.callbacks.onResponse({
      id: 'sub',
      ok: true,
      result: {
        type: 'snapshot',
        epoch: 'ep-1',
        seq: 1,
        workspaces: [
          { key: WS_A, layout: initialA },
          { key: WS_B, layout: initialB }
        ]
      },
      _meta: { runtimeId: 'rt-1' }
    })

    // Each window received only its owned share with sourceSeq = 1.
    expect(mainFrames[0]).toMatchObject({
      type: 'snapshot',
      seq: 0,
      sourceSeq: 1,
      workspaces: [{ key: WS_A }]
    })
    expect(popFrames[0]).toMatchObject({
      type: 'snapshot',
      seq: 0,
      sourceSeq: 1,
      workspaces: [{ key: WS_B }]
    })
    expect(satelliteFrames[0]).toMatchObject({
      type: 'snapshot',
      seq: 0,
      sourceSeq: 1,
      workspaces: []
    })

    // splitWorkspaceLayoutPort serves WS_A purely from memory with 0 disk partition reads.
    const readPartition = vi.fn(() => null)
    const port = splitWorkspaceLayoutPort({
      ownership: new WindowOwnershipService({}),
      sessionHostOf: () => HOST_ID,
      readPartition,
      remoteLayouts: () => manager,
      resolveWorkspace: (key) => workspaceIdentityOf(HOST_ID, key),
      apply: async () => ({ ok: false, code: 'workspace_not_found' })
    })
    expect(port.hasLayoutPartition?.(wsAId)).toBe(true)
    expect(port.readWorkspace?.(wsAId)?.tabs.map((t) => t.id)).toEqual([
      toWebTerminalSurfaceTabId('tab-1'),
      toWebTerminalSurfaceTabId('tab-2')
    ])
    expect(port.tabLabel?.(wsAId, toWebTerminalSurfaceTabId('tab-1'))).toBe('One')
    expect(port.readWorkspaceTabOverview?.(wsAId).map((entry) => entry.title)).toEqual([
      'One',
      'Two'
    ])
    expect(readPartition).not.toHaveBeenCalled()

    // applyInCommit translates desktop tab ID -> server tab ID, waits for frameSeq, commits tab-window share, and fans out!
    const tabWinFrames: WorkspaceLayoutStreamFrame[] = []
    const subTabWin = manager.subscribeForWindow({
      environmentId: ENV,
      subscriptionId: 'sub-tabwin',
      windowKey: 'win-tab',
      emit: (frame) => tabWinFrames.push(frame)
    })
    const commitReply = await port.applyInCommit!(
      wsAId,
      {
        type: 'splitGroup',
        workspace: WS_A,
        tabId: toWebTerminalSurfaceTabId('tab-2'),
        besideGroupId: 'g-1',
        direction: 'right'
      },
      (result, written) => {
        expect(result.groupId).toBe('g-pop')
        expect(written?.groups.map((g) => g.id)).toEqual(['g-1', 'g-pop'])
        shares.set(`${MAIN_WINDOW_KEY}|${wsAId}`, { kind: 'groups', groupIds: new Set(['g-1']) })
        shares.set(`win-tab|${wsAId}`, { kind: 'groups', groupIds: new Set(['g-pop']) })
        return true
      }
    )
    expect(commitReply.ok).toBe(true)
    expect(appliedServerCommands).toEqual([
      {
        type: 'splitGroup',
        workspace: WS_A,
        tabId: 'tab-2',
        besideGroupId: 'g-1',
        direction: 'right'
      }
    ])
    // Satellite window with zero claims stayed completely silent after the initial empty snapshot!
    expect(satelliteFrames).toHaveLength(1)
    // Tab window received its claimed group share via publishOwnerChange.
    const lastTabWinFrame = tabWinFrames.at(-1)
    expect(lastTabWinFrame?.type).toBe('records')
    if (lastTabWinFrame?.type === 'records') {
      expect(lastTabWinFrame.workspaces[0]).toMatchObject({
        key: WS_A,
        change: 'layout',
        layout: { groups: [{ id: 'g-pop', tabIds: ['tab-2'] }] }
      })
    }

    // Transient disconnect keeps downstream window subscriptions alive (no 'end' emitted) and preserves cache!
    upstreamOpens[0]!.callbacks.onClose()
    expect(manager.cacheFor(ENV)?.status).toBe('reconnecting')
    expect(port.readWorkspace?.(wsAId)).toBeDefined()
    expect(mainFrames.some((f) => f.type === 'end')).toBe(false)

    // Capability drop (server downgraded to old build without layout.remoteClient.v1) tears down pure-client & emits 'end'.
    currentStatus = statusSnapshot({ capabilities: [] })
    for (const listener of statusListeners) {
      listener(currentStatus)
    }
    expect(manager.isPureClientEnvironment(ENV)).toBe(false)
    expect(mainFrames.at(-1)).toEqual({ type: 'end' })
    expect(popFrames.at(-1)).toEqual({ type: 'end' })

    subMain.unsubscribe()
    subPop.unsubscribe()
    subSat.unsubscribe()
    subTabWin.unsubscribe()
    detach()
    manager.dispose()
  })
})
