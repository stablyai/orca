import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LAYOUT_CACHE_ORACLE_ENV } from '../../../shared/workspace-layout/layout-cache-oracle-diff'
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
import { workspaceLayoutFromPublished } from '../../../shared/workspace-layout/published-layout/workspace-layout-from-published'
import type { PublishedWorkspaceLayout } from '../../../shared/workspace-layout/published-layout/workspace-layout-published'
import {
  applyWorkspaceLayoutRecordChange,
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

beforeEach(() => vi.stubEnv(LAYOUT_CACHE_ORACLE_ENV, '1'))
afterEach(() => vi.unstubAllEnvs())

const ENV = 'env-remote-1'
const HOST_ID = toRuntimeExecutionHostId(ENV)
const WS_A = 'repo::/ws-a'
const WS_B = 'repo::/ws-b'
const LEAF_1 = '11111111-1111-4111-8111-111111111111'
const LEAF_2 = '22222222-2222-4222-8222-222222222222'

function foldFramesFor(
  frames: readonly WorkspaceLayoutStreamFrame[],
  workspaceKey: string
): (PublishedWorkspaceLayout | undefined)[] {
  let current: PublishedWorkspaceLayout | undefined
  const history: (PublishedWorkspaceLayout | undefined)[] = []
  for (const frame of frames) {
    if (frame.type === 'snapshot') {
      current = frame.workspaces.find((w) => w.key === workspaceKey)?.layout
      history.push(current)
    } else if (frame.type === 'records') {
      for (const change of frame.workspaces) {
        if (change.key === workspaceKey) {
          current = applyWorkspaceLayoutRecordChange(current, change)
        }
      }
      history.push(current)
    }
  }
  return history
}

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
  it('applies snapshots, gapless records, same-epoch reconnect diffs, new-epoch resets, and disconnect preservation', () => {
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

    // Before first snapshot: cache has no live snapshot and exposes no desktop layout.
    expect(cache.hadLiveSnapshot).toBe(false)
    expect(cache.desktopLayout(WS_A)).toBeUndefined()

    // 1. First live snapshot populates cache and indexes.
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

    // M1: upstream opens eagerly as soon as pure-client capability is verified, before any window subscribes.
    expect(upstreamOpens).toHaveLength(1)

    // M1: splitWorkspaceLayoutPort NEVER falls back to runtime:* disk partitions for pure-client hosts,
    // even before the first live snapshot arrives (when readPartition would return stale disk state).
    const staleDiskWorkspace = workspaceLayoutFromPublished(
      makeLayout(
        WS_A,
        [{ id: 'g-stale-disk', tabIds: ['tab-stale'] }],
        [terminalTab('tab-stale', LEAF_1, { title: 'Stale Disk Tab' })]
      )
    )
    const readPartition = vi.fn(() => ({
      layout: {
        hostId: HOST_ID,
        workspaces: { [WS_A]: staleDiskWorkspace },
        records: {},
        legacy: { terminalRowOwners: {} }
      },
      desktopView: {
        activeRepoId: null,
        activeWorktreeId: null,
        activeTabId: null,
        groups: {},
        lastFocusedAt: {},
        panes: {},
        editorDrafts: {}
      },
      facts: { tabLabels: {}, terminalRows: {}, scrollback: {}, browserTabs: {} }
    }))
    const port = splitWorkspaceLayoutPort({
      ownership: new WindowOwnershipService({}),
      sessionHostOf: () => HOST_ID,
      readPartition,
      remoteLayouts: () => manager,
      resolveWorkspace: (key) => workspaceIdentityOf(HOST_ID, key),
      apply: async () => ({ ok: false, code: 'workspace_not_found' })
    })
    expect(port.hasLayoutPartition?.(wsAId)).toBe(false)
    expect(port.readWorkspace?.(wsAId)).toBeUndefined()
    expect(port.tabLabel?.(wsAId, toWebTerminalSurfaceTabId('tab-1'))).toBeNull()
    expect(port.readWorkspaceTabOverview?.(wsAId)).toEqual([])
    expect(readPartition).not.toHaveBeenCalled()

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

    // 3 windows subscribed -> still exactly 1 upstream stream opened on the server!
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

    // applyInCommit holds workspace fanout until commit() updates shares so source window NEVER sees g-pop (M2).
    const tabWinFrames: WorkspaceLayoutStreamFrame[] = []
    const subTabWin = manager.subscribeForWindow({
      environmentId: ENV,
      subscriptionId: 'sub-tabwin',
      windowKey: 'win-tab',
      emit: (frame) => tabWinFrames.push(frame)
    })
    const mainCountBeforeCommit = mainFrames.length
    const resubFrames: WorkspaceLayoutStreamFrame[] = []
    const resubSubs: { unsubscribe: () => void }[] = []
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
        // Upstream seq 2 already arrived, yet fanout was held so main window saw zero intermediate frames.
        expect(mainFrames).toHaveLength(mainCountBeforeCommit)
        // R2-1: a window resubscribing while the transfer is held must NOT receive g-pop under the old share.
        resubSubs.push(
          manager.subscribeForWindow({
            environmentId: ENV,
            subscriptionId: 'sub-main-resub',
            windowKey: MAIN_WINDOW_KEY,
            emit: (frame) => resubFrames.push(frame)
          })
        )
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
    // Source window never received g-pop in any frame and now sees only g-1.
    const mainHistory = foldFramesFor(mainFrames, WS_A)
    for (const layout of mainHistory) {
      expect(layout?.groups.map((g) => g.id) ?? []).not.toContain('g-pop')
    }
    const lastMainFrame = mainFrames.at(-1)
    expect(lastMainFrame?.type).toBe('records')
    if (lastMainFrame?.type === 'records') {
      expect(lastMainFrame.sourceSeq).toBe(2)
    }
    expect(mainHistory.at(-1)?.groups).toEqual([{ id: 'g-1', tabIds: ['tab-1'] }])
    // R2-1: resubscribed main window never saw g-pop in its initial snapshot and ended on g-1 only.
    const resubHistory = foldFramesFor(resubFrames, WS_A)
    for (const layout of resubHistory) {
      expect(layout?.groups.map((g) => g.id) ?? []).not.toContain('g-pop')
    }
    expect(resubHistory.at(-1)?.groups).toEqual([{ id: 'g-1', tabIds: ['tab-1'] }])
    resubSubs.forEach((s) => s.unsubscribe())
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

    for (const s of [subMain, subPop, subSat, subTabWin]) {
      s.unsubscribe()
    }
    detach()
    manager.dispose()
  })

  it('holds fanout when frameSeq arrives after applyLayout resolves (M2) and fails commit on disconnect without calling commit() (S1)', async () => {
    const status = statusSnapshot()
    const upstreamOpens: RemoteLayoutUpstreamCallbacks[] = []
    const transport: RemoteServerLayoutTransport = {
      getInitialStatuses: () => [status],
      getStatus: (id) => (id === ENV ? status : null),
      onStatusChanged: () => () => {},
      subscribeLayout: async (_envId, callbacks) => {
        upstreamOpens.push(callbacks)
        return { close: () => {} }
      },
      applyLayout: async () => ({
        ok: true,
        result: { groupId: 'g-pop' },
        frameSeq: 2
      })
    }
    const wsAId = workspaceIdentityOf(HOST_ID, WS_A)
    const shares = new Map<string, WorkspaceShare>([
      [`${MAIN_WINDOW_KEY}|${wsAId}`, { kind: 'all' }],
      [`win-tab|${wsAId}`, { kind: 'none' }]
    ])
    const manager = new RemoteServerLayoutManager(
      (windowKey, ws) => shares.get(`${windowKey}|${ws}`) ?? { kind: 'none' }
    )
    const detach = manager.attachTransport(transport)
    const mainFrames: WorkspaceLayoutStreamFrame[] = []
    const tabFrames: WorkspaceLayoutStreamFrame[] = []
    const subMain = manager.subscribeForWindow({
      environmentId: ENV,
      subscriptionId: 'sub-main',
      windowKey: MAIN_WINDOW_KEY,
      emit: (frame) => mainFrames.push(frame)
    })
    const subTab = manager.subscribeForWindow({
      environmentId: ENV,
      subscriptionId: 'sub-tab',
      windowKey: 'win-tab',
      emit: (frame) => tabFrames.push(frame)
    })

    const initialA = makeLayout(
      WS_A,
      [{ id: 'g-1', tabIds: ['tab-1', 'tab-2'] }],
      [
        terminalTab('tab-1', LEAF_1, { ptyId: 'pty-1', terminalHandle: 'h-1', title: 'One' }),
        terminalTab('tab-2', LEAF_2, { ptyId: 'pty-2', terminalHandle: 'h-2', title: 'Two' })
      ]
    )
    upstreamOpens[0]!.onResponse({
      id: 'sub',
      ok: true,
      result: {
        type: 'snapshot',
        epoch: 'ep-1',
        seq: 1,
        workspaces: [{ key: WS_A, layout: initialA }]
      },
      _meta: { runtimeId: 'rt-1' }
    })

    // M2 second wire ordering: applyLayout resolves FIRST, then records frame seq 2 arrives while awaiting waitForSeq.
    const commitPromise = manager.applyInCommit(
      wsAId,
      {
        type: 'splitGroup',
        workspace: WS_A,
        tabId: toWebTerminalSurfaceTabId('tab-2'),
        besideGroupId: 'g-1',
        direction: 'right'
      },
      (_result, written) => {
        expect(written?.groups.map((g) => g.id)).toEqual(['g-1', 'g-pop'])
        expect(mainFrames).toHaveLength(1)
        shares.set(`${MAIN_WINDOW_KEY}|${wsAId}`, { kind: 'groups', groupIds: new Set(['g-1']) })
        shares.set(`win-tab|${wsAId}`, { kind: 'groups', groupIds: new Set(['g-pop']) })
        return true
      }
    )
    await Promise.resolve()
    const afterSplit = makeLayout(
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
    upstreamOpens[0]!.onResponse({
      id: 'sub',
      ok: true,
      result: {
        type: 'records',
        epoch: 'ep-1',
        seq: 2,
        workspaces: [{ key: WS_A, change: 'layout', layout: afterSplit }]
      },
      _meta: { runtimeId: 'rt-1' }
    })
    expect((await commitPromise).ok).toBe(true)
    expect(mainFrames).toHaveLength(2)
    const mainHistory2 = foldFramesFor(mainFrames, WS_A)
    for (const layout of mainHistory2) {
      expect(layout?.groups.map((g) => g.id) ?? []).not.toContain('g-pop')
    }
    expect(mainFrames[1]?.type).toBe('records')
    if (mainFrames[1]?.type === 'records') {
      expect(mainFrames[1].sourceSeq).toBe(2)
    }
    expect(mainHistory2.at(-1)?.groups).toEqual([{ id: 'g-1', tabIds: ['tab-1'] }])
    expect(foldFramesFor(tabFrames, WS_A).at(-1)?.groups).toEqual([
      { id: 'g-pop', tabIds: ['tab-2'] }
    ])

    // S1: disconnect while awaiting seq 3 must fail with group_set_changed and NEVER invoke commit() on stale layout.
    const commitSpy = vi.fn(() => true)
    const disconnectedTransport: RemoteServerLayoutTransport = {
      ...transport,
      applyLayout: async () => ({ ok: true, result: { groupId: 'g-3' }, frameSeq: 3 })
    }
    const manager2 = new RemoteServerLayoutManager(
      (windowKey, ws) => shares.get(`${windowKey}|${ws}`) ?? { kind: 'none' }
    )
    const detach2 = manager2.attachTransport(disconnectedTransport)
    upstreamOpens.at(-1)!.onResponse({
      id: 'sub',
      ok: true,
      result: {
        type: 'snapshot',
        epoch: 'ep-1',
        seq: 1,
        workspaces: [{ key: WS_A, layout: initialA }]
      },
      _meta: { runtimeId: 'rt-1' }
    })
    const pendingCommit = manager2.applyInCommit(
      wsAId,
      {
        type: 'splitGroup',
        workspace: WS_A,
        tabId: toWebTerminalSurfaceTabId('tab-2'),
        besideGroupId: 'g-1',
        direction: 'right'
      },
      commitSpy
    )
    await Promise.resolve()
    upstreamOpens.at(-1)!.onClose()
    const failedReply = await pendingCommit
    expect(failedReply).toEqual({ ok: false, code: 'group_set_changed' })
    expect(commitSpy).not.toHaveBeenCalled()

    subMain.unsubscribe()
    subTab.unsubscribe()
    detach()
    detach2()
    manager.dispose()
    manager2.dispose()
  })

  it('remembers layout.subscribe refusal per (pairingRevision, runtimeId) and fires onLayoutCommitted only for structural changes (S2, S6)', async () => {
    const statusListeners = new Set<(snapshot: RuntimeHostStatusSnapshot) => void>()
    let currentStatus = statusSnapshot()
    const upstreamOpens: RemoteLayoutUpstreamCallbacks[] = []
    const directApplied: unknown[] = []
    const transport: RemoteServerLayoutTransport = {
      getInitialStatuses: () => [currentStatus],
      getStatus: (id) => (id === ENV ? currentStatus : null),
      onStatusChanged: (listener) => {
        statusListeners.add(listener)
        return () => statusListeners.delete(listener)
      },
      subscribeLayout: async (_envId, callbacks) => {
        upstreamOpens.push(callbacks)
        return { close: () => {} }
      },
      applyLayout: async (_envId, cmd) => {
        directApplied.push(cmd)
        return { ok: true, result: { groupId: 'g-main-2' }, frameSeq: 4 }
      }
    }
    const manager = new RemoteServerLayoutManager(() => ({ kind: 'all' }))
    const commits: string[] = []
    const offCommit = manager.onLayoutCommitted((envId) => commits.push(envId))
    const detach = manager.attachTransport(transport)

    const refusedCodes: string[] = []
    const sub1 = manager.subscribeForWindow({
      environmentId: ENV,
      subscriptionId: 'sub-1',
      windowKey: MAIN_WINDOW_KEY,
      emit: () => {},
      onRefused: (code) => refusedCodes.push(code)
    })
    expect(upstreamOpens).toHaveLength(1)

    // S2: upstream refuses layout.subscribe -> window gets onRefused, not silent retry loop.
    upstreamOpens[0]!.onResponse({
      id: 'sub',
      ok: false,
      error: { code: 'method_not_found', message: 'method_not_found' }
    })
    expect(refusedCodes).toEqual(['method_not_found'])
    expect(manager.isPureClientEnvironment(ENV)).toBe(false)

    // Same (pairingRevision, runtimeId) status tick and resubscribe do NOT reopen upstream.
    const notify = () => statusListeners.forEach((l) => l(currentStatus))
    notify()
    const sub2 = manager.subscribeForWindow({
      environmentId: ENV,
      subscriptionId: 'sub-2',
      windowKey: MAIN_WINDOW_KEY,
      emit: () => {},
      onRefused: (code) => refusedCodes.push(code)
    })
    expect(upstreamOpens).toHaveLength(1)
    expect(refusedCodes).toEqual(['method_not_found', 'method_not_found'])

    // Server restarts with a new runtimeId (same pairingRevision): connecting does NOT wedge premature upstream, then ready clears refusal.
    currentStatus = statusSnapshot({
      transport: 'connecting',
      status: { ...currentStatus.status!, runtimeId: 'rt-2' }
    })
    notify()
    expect(manager.isPureClientEnvironment(ENV)).toBe(true)
    expect(upstreamOpens).toHaveLength(1)
    currentStatus = statusSnapshot({
      transport: 'ready',
      status: { ...currentStatus.status!, runtimeId: 'rt-2' }
    })
    notify()
    expect(upstreamOpens).toHaveLength(2)

    // S6: onLayoutCommitted fires on snapshot and structural records, NOT on title-only or binding-only records.
    const sendRt2 = (result: unknown) =>
      upstreamOpens[1]!.onResponse({ id: 'sub', ok: true, result, _meta: { runtimeId: 'rt-2' } })
    const ws1 = makeLayout(
      WS_A,
      [{ id: 'g-1', tabIds: ['tab-1'] }],
      [terminalTab('tab-1', LEAF_1, { ptyId: 'pty-1', terminalHandle: 'h-1', title: 'Shell' })]
    )
    sendRt2({ type: 'snapshot', epoch: 'ep-2', seq: 1, workspaces: [{ key: WS_A, layout: ws1 }] })
    expect(commits).toHaveLength(1)

    // Non-structural bindings-only + paneTrees liveTitle records frame -> 0 extra commit notifications.
    const ws2 = makeLayout(
      WS_A,
      [{ id: 'g-1', tabIds: ['tab-1'] }],
      [
        {
          ...ws1.tabs[0]!,
          terminal: {
            root: { type: 'leaf', leafId: LEAF_1 },
            panes: [{ leafId: LEAF_1, ptyId: 'pty-1', terminalHandle: 'h-2', liveTitle: 'vim' }]
          }
        }
      ]
    )
    const diff = (a: PublishedWorkspaceLayout, b: PublishedWorkspaceLayout) =>
      diffPublishedLayouts(WS_A, indexPublishedLayout(a), indexPublishedLayout(b), b)!
    sendRt2({ type: 'records', epoch: 'ep-2', seq: 2, workspaces: [diff(ws1, ws2)] })
    expect(commits).toHaveLength(1)

    // Structural tabs/groups change -> fires onLayoutCommitted!
    const ws3 = makeLayout(
      WS_A,
      [{ id: 'g-1', tabIds: ['tab-1', 'tab-2'] }],
      [ws2.tabs[0]!, terminalTab('tab-2', LEAF_2)]
    )
    sendRt2({ type: 'records', epoch: 'ep-2', seq: 3, workspaces: [diff(ws2, ws3)] })
    expect(commits).toHaveLength(2)

    // S4: applyDirect translates desktop tab IDs -> server tab IDs for main-window group commands on split workspaces.
    const directReply = await manager.applyDirect(workspaceIdentityOf(HOST_ID, WS_A), {
      type: 'splitGroup',
      workspace: WS_A,
      tabId: toWebTerminalSurfaceTabId('tab-1'),
      besideGroupId: 'g-1',
      direction: 'right'
    })
    expect(directReply).toEqual({ ok: true, result: { groupId: 'g-main-2' }, frameSeq: 4 })
    expect(directApplied).toEqual([
      {
        type: 'splitGroup',
        workspace: WS_A,
        tabId: 'tab-1',
        besideGroupId: 'g-1',
        direction: 'right'
      }
    ])

    // Pure-client host never returns null from applyDirect (never falls through to local runtime:* disk), even on unsupported commands or non-live transport; non-pure-client hosts return null.
    const unsupportedReply = await manager.applyDirect(workspaceIdentityOf(HOST_ID, WS_A), {
      type: 'setDefaultTabsApplied',
      workspace: WS_A
    })
    expect(unsupportedReply).toEqual({ ok: false, code: 'workspace_not_found' })
    expect(
      manager.applyDirect(workspaceIdentityOf('local', WS_A), {
        type: 'createEmptyGroup',
        workspace: WS_A,
        groupId: 'g-local',
        split: { besideGroupId: 'g-1', direction: 'right' }
      })
    ).toBeNull()

    const cleanup = [sub1, sub2]
    cleanup.forEach((s) => s.unsubscribe())
    offCommit()
    detach()
    manager.dispose()
  })
})
