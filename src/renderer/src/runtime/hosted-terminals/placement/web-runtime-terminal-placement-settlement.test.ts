// @vitest-environment happy-dom

import { afterEach, beforeEach, expect, it } from 'vitest'
import { AGENT_SESSION_HOST_AUTHORITY_RUNTIME_CAPABILITY } from '#shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import type { RuntimeMobileSessionTerminalClientTab } from '#shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type { RuntimeMobileSessionTabsResult } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import type { TabGroupLayoutNode } from '#shared/workspace-layout/tab-groups/tab-types'
import { moveTabsToWindow, moveTabToNewWindow } from '@/lib/workspace/ownership/tab-window-moves'
import { workspaceRefForRenderer } from '@/lib/workspace/ownership/window-ownership-snapshot-queries'
import {
  _resetLayoutFramePositionForTests,
  beginLayoutFramePositions
} from '@/runtime/workspace-layout/frames/layout-frame-position'
import { takeMatchingHeldDragEnds } from '@/runtime/workspace-layout/intents/layout-owner-pane-intents'
import { holdTabDropThroughLayoutOwner } from '@/runtime/workspace-layout/commands/tab-drag-layout-owner-hold'
import { dropTabThroughLayoutOwner } from '@/runtime/workspace-layout/commands/tab-group-layout-owner-commands'
import {
  capturePairedLocalSplitLayoutFromState,
  movePairedLocalFrameTabToGroup,
  pairedLocalSplitLayoutStore,
  projectPairedServerLayoutWithLocalSplits,
  resetPairedLocalSplitLayoutStateForTests
} from '@/runtime/workspace-layout/server/paired-local-split-layout-controller'
import { setPairedLocalSplitLayoutHostSupported } from '@/runtime/workspace-layout/server/paired-local-split-layout-pending'
import { provideServerLayoutApplyRoutes } from '@/runtime/workspace-layout/server/server-layout-apply-routes'
import { useAppStore } from '@/store/index'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { setFrameDrawnServerWorkspaces } from '../../web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import { mirrorWebRuntimeTabMove } from '../../web-session-tabs-sync/placement/web-runtime-tab-move-mirror'
import { applyWebSessionTabsSnapshot } from '../../web-session-tabs-sync/snapshots/snapshot-api'
import {
  ENV,
  LEAF_ID,
  makeSnapshot,
  NOW,
  resetWebSessionTabsSyncTestState,
  WT
} from '../../web-session-tabs-sync/testing/web-session-tabs-sync.test-fixture'
import { createWebRuntimeSessionTerminalResult } from '../creation/web-runtime-terminal-create-operation'
import { settleWebRuntimeTerminalPlacement } from './web-runtime-terminal-placement-settlement'
import {
  clearWebSessionTerminalPlacementsForWorktree,
  currentWebSessionTerminalUserMoveSeq,
  noteWebSessionTerminalUserMove,
  recordWebSessionTerminalPlacement,
  webTerminalMirroredTabId,
  webTerminalPlacementParentTabId
} from './web-session-terminal-placement'

const HOST_ID = toRuntimeExecutionHostId(ENV)

const leaf = (groupId: string): TabGroupLayoutNode => ({ type: 'leaf', groupId })
const split = (first: TabGroupLayoutNode, second: TabGroupLayoutNode): TabGroupLayoutNode => ({
  type: 'split',
  direction: 'horizontal',
  first,
  second,
  ratio: 0.5
})
const group = (id: string, ...t: string[]) => ({ id, activeTabId: t[0] ?? null, tabOrder: t })
const surface = (id: string, isActive = false): RuntimeMobileSessionTerminalClientTab => ({
  type: 'terminal',
  id: `${id}::${LEAF_ID}`,
  title: id,
  parentTabId: id,
  leafId: LEAF_ID,
  isActive,
  status: 'ready',
  terminal: `term-${id}`
})
const apply = (snapshot: RuntimeMobileSessionTabsResult) =>
  useAppStore.setState(applyWebSessionTabsSnapshot(useAppStore.getState(), snapshot, ENV, NOW))
const tabGroupOf = (id: string) =>
  useAppStore.getState().unifiedTabsByWorktree[WT]?.find((tab) => tab.id === id)?.groupId
const groupOrderOf = (id: string) =>
  useAppStore.getState().groupsByWorktree[WT]?.find((candidate) => candidate.id === id)?.tabOrder
const ok = (result: unknown) => ({ id: '1', ok: true, result, _meta: { runtimeId: ENV } })
const flushMicrotasks = async (): Promise<void> => {
  for (let i = 0; i < 8; i += 1) {
    await Promise.resolve()
  }
}

let savedApi: typeof window.api
beforeEach(() => {
  savedApi = window.api
})
afterEach(() => {
  _resetLayoutFramePositionForTests()
  resetWebSessionTabsSyncTestState()
  resetPairedLocalSplitLayoutStateForTests()
  clearWebSessionTerminalPlacementsForWorktree(ENV, WT)
  setFrameDrawnServerWorkspaces(ENV, new Set())
  useAppStore.setState(useAppStore.getInitialState(), true)
  Object.assign(window, { api: savedApi })
})

it('keeps early-snapshot placement repair and prevents post-split snap-back', () => {
  Object.assign(window, {
    api: { ...window.api, runtimeEnvironments: { call: async () => ok({ moved: true }) } }
  })
  const wt = makeWorktree({ id: WT, repoId: 'repo', path: '/worktree', hostId: HOST_ID })
  useAppStore.setState({ worktreesByRepo: { repo: [wt] } })
  const tNew = webTerminalMirroredTabId('t-new')
  const tabs = [surface('t0', true), surface('t1'), surface('t-new')]
  const groups = [group('G0', 't0', 't-new'), group('G2', 't1')]
  const applyHost = (snapshotVersion: number) =>
    apply(makeSnapshot(tabs, { snapshotVersion, activeGroupId: 'G0', tabGroups: groups }))

  apply(
    makeSnapshot([surface('t0', true), surface('t1')], {
      activeGroupId: 'G0',
      tabGroups: [group('G0', 't0'), group('G2', 't1')],
      tabGroupLayout: split(leaf('G0'), leaf('G2'))
    })
  )
  applyHost(2)
  recordWebSessionTerminalPlacement({
    environmentId: ENV,
    worktreeId: WT,
    hostTabId: 't-new',
    groupId: 'G2'
  })
  applyHost(3)
  expect(tabGroupOf(tNew)).toBe('G2')

  const splitDrop = { worktreeId: WT, groupId: 'G2', splitDirection: 'right' as const }
  useAppStore.getState().dropUnifiedTab(tNew, splitDrop)
  const splitId = tabGroupOf(tNew) ?? ''
  mirrorWebRuntimeTabMove({
    kind: 'split',
    worktreeId: WT,
    tabId: tNew,
    targetGroupId: 'G2',
    splitDirection: 'right'
  })

  applyHost(4)
  expect(tabGroupOf(tNew)).toBe(splitId)
  expect(groupOrderOf('G2')).toEqual([webTerminalMirroredTabId('t1')])
  expect(groupOrderOf(splitId)).toEqual([tNew])
  expect(useAppStore.getState().layoutByWorktree[WT]).toEqual({
    ...split(leaf('G0'), split(leaf('G2'), leaf(splitId))),
    ratio: 0.333
  })
})

it('skips frame-drawn settlement snap-back after a user move', async () => {
  const t0 = webTerminalMirroredTabId('t0')
  const tNew = webTerminalMirroredTabId('t-new')
  const splitLayout = split(leaf('G1'), leaf('G2'))
  apply(
    makeSnapshot([surface('t0'), surface('t-new', true)], {
      activeGroupId: 'G2',
      tabGroups: [group('G1', 't0'), group('G2', 't-new')],
      tabGroupLayout: splitLayout
    })
  )
  setFrameDrawnServerWorkspaces(ENV, new Set([WT]))

  const seq1 = currentWebSessionTerminalUserMoveSeq()
  noteWebSessionTerminalUserMove(WT, tNew)
  await settleWebRuntimeTerminalPlacement(ENV, WT, 't-new', {
    groupId: 'G1',
    afterTabId: t0,
    activate: true,
    createMoveSeq: seq1
  })
  expect(tabGroupOf(tNew)).toBe('G2')
  expect(groupOrderOf('G1')).toEqual([t0])
  expect(groupOrderOf('G2')).toEqual([tNew])
  expect(useAppStore.getState().layoutByWorktree[WT]).toEqual(splitLayout)
})

type RpcCall = { method: string; params?: Record<string, unknown> }

function setupEnsureAgentEnv(args: {
  hostTabId: string
  returnedTabId?: string
  runtimeCall: (call: RpcCall) => Promise<ReturnType<typeof ok>>
  onEnsure: () => Promise<void> | void
}) {
  const hostGroupByTab = new Map<string, string>()
  let moveCalls = 0
  const envCall = async ({ method, params }: RpcCall) => {
    if (method === 'status.get') {
      return ok({
        runtimeId: ENV,
        runtimeProtocolVersion: 3,
        minCompatibleRuntimeClientVersion: 2,
        hostPlatform: 'linux',
        graphStatus: 'ready',
        capabilities: [AGENT_SESSION_HOST_AUTHORITY_RUNTIME_CAPABILITY]
      })
    }
    if (method === 'terminal.ensureAgentSession') {
      hostGroupByTab.set(args.hostTabId, 'G0')
      await args.onEnsure()
      return ok({
        terminal: {
          tabId: args.returnedTabId ?? args.hostTabId,
          paneKey: `${args.hostTabId}:${LEAF_ID}`
        }
      })
    }
    if (method === 'session.tabs.move' && typeof params?.targetGroupId === 'string') {
      moveCalls += 1
      hostGroupByTab.set(
        webTerminalPlacementParentTabId(String(params.tabId)),
        params.targetGroupId
      )
      return ok({ moved: true })
    }
    if (method === 'session.tabs.list') {
      const target = hostGroupByTab.get(args.hostTabId) ?? 'G0'
      return ok(
        makeSnapshot([surface(args.hostTabId, true)], {
          activeGroupId: target,
          tabGroups: [group(target, args.hostTabId)]
        })
      )
    }
    return ok({ ok: true })
  }
  Object.assign(window, {
    api: {
      ...window.api,
      runtime: { call: args.runtimeCall },
      runtimeEnvironments: { call: envCall }
    }
  })
  return {
    hostGroupByTab,
    getMoveCalls: () => moveCalls,
    runCreate: () =>
      createWebRuntimeSessionTerminalResult({
        environmentId: ENV,
        worktreeId: WT,
        targetGroupId: 'G1',
        launchAgent: 'claude',
        agentSessionKind: 'resume',
        providerSession: { key: 'session_id', id: 'sess-1' },
        activate: false,
        selectWorktree: false
      })
  }
}

it('keeps a popped-out agent terminal out of targetGroupId after ensure', async () => {
  const hostTabId = 't-resume'
  const claimCalled = Promise.withResolvers<void>()
  const claimReply = Promise.withResolvers<ReturnType<typeof ok>>()
  let claimPromise: Promise<unknown> | undefined
  const harness = setupEnsureAgentEnv({
    hostTabId,
    returnedTabId: `${hostTabId}::${LEAF_ID}`,
    runtimeCall: async ({ method }) => {
      if (method !== 'window.claim') {
        return ok({ ok: true, windowKey: 'win-2' })
      }
      claimCalled.resolve()
      return await claimReply.promise
    },
    onEnsure: () => {
      claimPromise = moveTabToNewWindow(
        workspaceRefForRenderer(WT, HOST_ID),
        webTerminalMirroredTabId(hostTabId)
      )
    }
  })

  const createPromise = harness.runCreate()
  await claimCalled.promise
  await flushMicrotasks()
  expect(harness.getMoveCalls()).toBe(0)

  harness.hostGroupByTab.set(hostTabId, 'G_POPOUT')
  claimReply.resolve(ok({ ok: true, windowKey: 'win-2' }))
  await Promise.all([claimPromise, createPromise])
  expect(harness.getMoveCalls()).toBe(0)
  expect(harness.hostGroupByTab.get(hostTabId)).toBe('G_POPOUT')
  expect(tabGroupOf(webTerminalMirroredTabId(hostTabId))).toBe('G_POPOUT')
})

it('places a resumed agent terminal into targetGroupId after a refused window move', async () => {
  for (const deferred of [false, true]) {
    resetWebSessionTabsSyncTestState()
    clearWebSessionTerminalPlacementsForWorktree(ENV, WT)
    useAppStore.setState(useAppStore.getInitialState(), true)
    const hostTabId = deferred ? 't-resume-deferred' : 't-resume-fast'
    const claimCalled = Promise.withResolvers<void>()
    const claimReply = Promise.withResolvers<ReturnType<typeof ok>>()
    let claimPromise: Promise<unknown> | undefined
    const harness = setupEnsureAgentEnv({
      hostTabId,
      returnedTabId: `${hostTabId}::${LEAF_ID}`,
      runtimeCall: async () => {
        claimCalled.resolve()
        return deferred ? await claimReply.promise : ok({ ok: false, code: 'busy' })
      },
      onEnsure: async () => {
        claimPromise = moveTabToNewWindow(
          workspaceRefForRenderer(WT, HOST_ID),
          webTerminalMirroredTabId(hostTabId)
        )
        if (!deferred) {
          await claimPromise
        }
      }
    })

    const createPromise = harness.runCreate()
    if (deferred) {
      await claimCalled.promise
      await flushMicrotasks()
      expect(harness.getMoveCalls()).toBe(0)
      claimReply.resolve(ok({ ok: false, code: 'target_failed' }))
    }
    await Promise.all([claimPromise, createPromise])
    expect(harness.getMoveCalls()).toBe(1)
    expect(harness.hostGroupByTab.get(hostTabId)).toBe('G1')
    expect(tabGroupOf(webTerminalMirroredTabId(hostTabId))).toBe('G1')
  }
})

it('pauses snapshot placement during moveTabsToWindow and settles after a thrown RPC', async () => {
  const tNew = webTerminalMirroredTabId('t-new')
  const tabs = [surface('t0', true), surface('t1'), surface('t-new')]
  const groups = [group('G0', 't0', 't-new'), group('G2', 't1')]
  const moveReply = Promise.withResolvers<ReturnType<typeof ok>>()
  Object.assign(window, {
    api: { ...window.api, runtime: { call: async () => await moveReply.promise } }
  })
  apply(
    makeSnapshot(tabs, {
      activeGroupId: 'G0',
      tabGroups: groups,
      tabGroupLayout: split(leaf('G0'), leaf('G2'))
    })
  )
  const seq = currentWebSessionTerminalUserMoveSeq()
  recordWebSessionTerminalPlacement({
    environmentId: ENV,
    worktreeId: WT,
    hostTabId: 't-new',
    groupId: 'G2'
  })

  const movePromise = moveTabsToWindow(workspaceRefForRenderer(WT, HOST_ID), [tNew], 'win-2')
  const settlePromise = settleWebRuntimeTerminalPlacement(ENV, WT, 't-new', {
    groupId: 'G2',
    activate: false,
    createMoveSeq: seq
  })
  apply(makeSnapshot(tabs, { snapshotVersion: 2, activeGroupId: 'G0', tabGroups: groups }))
  await flushMicrotasks()
  expect(tabGroupOf(tNew)).toBe('G0')

  moveReply.reject(new Error('ipc lost'))
  await expect(movePromise).rejects.toThrow('ipc lost')
  await settlePromise
  expect(tabGroupOf(tNew)).toBe('G2')
})

it('handles refused and applied layout-owner drops even after a held drag frame settles', async () => {
  const tNew = webTerminalMirroredTabId('t-new')
  const t2 = webTerminalMirroredTabId('t2')
  const replies: PromiseWithResolvers<ReturnType<typeof ok>>[] = []
  Object.assign(window, {
    api: {
      ...window.api,
      runtime: {
        call: async () => {
          const deferred = Promise.withResolvers<ReturnType<typeof ok>>()
          replies.push(deferred)
          return await deferred.promise
        }
      }
    }
  })
  const seed = () => {
    resetWebSessionTabsSyncTestState()
    clearWebSessionTerminalPlacementsForWorktree(ENV, WT)
    useAppStore.setState(useAppStore.getInitialState(), true)
    beginLayoutFramePositions()
    apply(
      makeSnapshot([surface('t0', true), surface('t1'), surface('t2'), surface('t-new')], {
        activeGroupId: 'G0',
        tabGroups: [group('G0', 't0', 't-new'), group('G1', 't1'), group('G2', 't2')],
        tabGroupLayout: split(leaf('G0'), split(leaf('G1'), leaf('G2')))
      })
    )
    return currentWebSessionTerminalUserMoveSeq()
  }
  const startHeldAndResolveFrame = () => {
    const seq = seed()
    expect(
      holdTabDropThroughLayoutOwner(
        WT,
        { kind: 'move', tabId: tNew, groupId: 'G2' },
        { snapshot: null, onFrame: () => {}, onSettled: () => {} }
      )
    ).not.toBeNull()
    const held = takeMatchingHeldDragEnds([WT], {
      [WT]: {
        worktreeId: WT,
        groups: [{ id: 'G2', tabIds: [t2, tNew] }],
        tabs: [],
        editorFiles: [],
        browserTabs: []
      }
    })
    expect(held).toHaveLength(1)
    held[0]!.resolve()
    return seq
  }

  const seq1 = seed()
  expect(dropTabThroughLayoutOwner(WT, { kind: 'move', tabId: tNew, groupId: 'G2' })).toBe(true)
  const settle1 = settleWebRuntimeTerminalPlacement(ENV, WT, 't-new', {
    groupId: 'G1',
    activate: false,
    createMoveSeq: seq1
  })
  await flushMicrotasks()
  expect(tabGroupOf(tNew)).toBe('G0')
  replies.shift()!.resolve(ok({ ok: false, code: 'group_not_found' }))
  await settle1
  expect(tabGroupOf(tNew)).toBe('G1')

  const seq2 = startHeldAndResolveFrame()
  const settle2 = settleWebRuntimeTerminalPlacement(ENV, WT, 't-new', {
    groupId: 'G1',
    activate: false,
    createMoveSeq: seq2
  })
  await flushMicrotasks()
  expect(tabGroupOf(tNew)).toBe('G0')
  replies.shift()!.resolve(ok({ ok: false, code: 'group_not_found' }))
  await settle2
  expect(tabGroupOf(tNew)).toBe('G1')

  const seq3 = startHeldAndResolveFrame()
  useAppStore.getState().moveUnifiedTabToGroup(tNew, 'G2')
  const settle3 = settleWebRuntimeTerminalPlacement(ENV, WT, 't-new', {
    groupId: 'G1',
    activate: false,
    createMoveSeq: seq3
  })
  replies.shift()!.resolve(ok({ ok: true, result: {} }))
  await settle3
  expect(tabGroupOf(tNew)).toBe('G2')
})

it('preserves a committed move when an overlapping move is refused busy', async () => {
  const tNew = webTerminalMirroredTabId('t-new')
  const workspace = workspaceRefForRenderer(WT, HOST_ID)
  const claimReply = Promise.withResolvers<ReturnType<typeof ok>>()
  const busyReply = Promise.withResolvers<ReturnType<typeof ok>>()
  Object.assign(window, {
    api: {
      ...window.api,
      runtime: {
        call: async ({ method }: RpcCall) =>
          method === 'window.claim' ? await claimReply.promise : await busyReply.promise
      }
    }
  })
  apply(
    makeSnapshot([surface('t0', true), surface('t1'), surface('t-new')], {
      activeGroupId: 'G2',
      tabGroups: [group('G0', 't0'), group('G1', 't1'), group('G2', 't-new')],
      tabGroupLayout: split(leaf('G0'), split(leaf('G1'), leaf('G2')))
    })
  )
  const seq = currentWebSessionTerminalUserMoveSeq()
  const claimPromise = moveTabToNewWindow(workspace, tNew)
  const busyPromise = moveTabsToWindow(workspace, [tNew], 'win-2')
  const settlePromise = settleWebRuntimeTerminalPlacement(ENV, WT, 't-new', {
    groupId: 'G1',
    activate: false,
    createMoveSeq: seq
  })

  busyReply.resolve(ok({ ok: false, code: 'busy' }))
  await busyPromise
  await flushMicrotasks()
  expect(tabGroupOf(tNew)).toBe('G2')

  claimReply.resolve(ok({ ok: true, windowKey: 'win-3' }))
  await Promise.all([claimPromise, settlePromise])
  expect(tabGroupOf(tNew)).toBe('G2')
})

it('relocates an already-drawn separate-layout terminal to targetGroupId without stealing focus', async () => {
  const t0 = webTerminalMirroredTabId('t0')
  const t1 = webTerminalMirroredTabId('t1')
  const tNew = webTerminalMirroredTabId('t-new')
  const tLate = webTerminalMirroredTabId('t-late')
  const splitLayout = split(leaf('G0'), leaf('G1'))
  const wt = makeWorktree({ id: WT, repoId: 'repo', path: '/worktree', hostId: HOST_ID })

  useAppStore.setState({
    worktreesByRepo: { repo: [wt] },
    activeWorktreeId: WT,
    settings: { ...getDefaultSettings('/home/dev'), keepPairedSplitLayoutSeparate: true }
  })
  setPairedLocalSplitLayoutHostSupported(ENV, true)
  apply(
    makeSnapshot([surface('t0', true), surface('t1')], {
      activeGroupId: 'G0',
      tabGroups: [group('G0', 't0'), group('G1', 't1')],
      tabGroupLayout: splitLayout
    })
  )
  capturePairedLocalSplitLayoutFromState(ENV, WT, useAppStore.getState())
  setFrameDrawnServerWorkspaces(ENV, new Set([WT]))
  const stopRoutes = provideServerLayoutApplyRoutes(ENV, (worktreeId) =>
    worktreeId === WT
      ? {
          environmentId: ENV,
          serverTabId: (id) => id,
          desktopTabId: (id) => id,
          redraw: () => {},
          supportsExplicitEditorLifecycleTargets: true,
          moveLocalTabToGroup: (tabId, groupId, index, activate) =>
            movePairedLocalFrameTabToGroup(
              useAppStore.getState(),
              worktreeId,
              tabId,
              groupId,
              index,
              activate
            )
        }
      : null
  )

  const projectFrame = (tabIds: string[]) =>
    projectPairedServerLayoutWithLocalSplits(
      ENV,
      WT,
      useAppStore.getState(),
      {
        worktreeId: WT,
        groups: [{ id: 'r1', tabIds }],
        groupLayout: leaf('r1'),
        tabs: tabIds.map((id, idx) => ({
          id,
          kind: 'terminal' as const,
          entityId: id,
          executionHostId: HOST_ID,
          createdAt: 100 + idx,
          customTitle: null,
          color: null
        })),
        editorFiles: [],
        browserTabs: []
      },
      {
        activeRepoId: null,
        activeWorktreeId: WT,
        activeTabId: t0,
        activeTabIdByWorktree: {},
        activeGroupIdByWorktree: {},
        activeFileIdByWorktree: {},
        activeBrowserTabIdByWorktree: {},
        activeTabTypeByWorktree: {},
        markdownFrontmatterVisible: {},
        groups: {},
        lastFocusedAt: {},
        panes: {},
        editorDrafts: {}
      }
    )

  const drawFrameInStore = (snapshot: RuntimeMobileSessionTabsResult): void => {
    // applyWebSessionTabsSnapshot skips frame-drawn workspaces; mirror a frame flush into useAppStore.
    setFrameDrawnServerWorkspaces(ENV, new Set())
    apply(snapshot)
    setFrameDrawnServerWorkspaces(ENV, new Set([WT]))
  }

  try {
    // Raced ordering: server frame draws t-new into active G0 BEFORE createTerminal RPC resolves.
    Object.assign(window, {
      api: {
        ...window.api,
        runtimeEnvironments: {
          call: async ({ method }: RpcCall) => {
            if (method === 'session.tabs.createTerminal') {
              const projected = projectFrame([t0, t1, tNew])
              expect(projected.layout.groups).toEqual([
                { id: 'G0', tabIds: [t0, tNew] },
                { id: 'G1', tabIds: [t1] }
              ])
              drawFrameInStore(
                makeSnapshot([surface('t0', true), surface('t1'), surface('t-new')], {
                  snapshotVersion: 2,
                  activeGroupId: 'G0',
                  tabGroups: [group('G0', 't0', 't-new'), group('G1', 't1')],
                  tabGroupLayout: splitLayout
                })
              )
              return ok({ tab: { id: 't-new', leafId: LEAF_ID } })
            }
            if (method === 'session.tabs.list') {
              return ok(
                makeSnapshot([surface('t0', true), surface('t1'), surface('t-new')], {
                  snapshotVersion: 3,
                  activeGroupId: 'G0',
                  tabGroups: [group('G0', 't0', 't-new'), group('G1', 't1')],
                  tabGroupLayout: splitLayout
                })
              )
            }
            return ok({ ok: true })
          }
        }
      }
    })

    const raced = await createWebRuntimeSessionTerminalResult({
      environmentId: ENV,
      worktreeId: WT,
      targetGroupId: 'G1',
      activate: false,
      selectWorktree: false
    })
    expect(raced.outcome.status).toBe('created')
    expect(tabGroupOf(tNew)).toBe('G1')
    expect(useAppStore.getState().activeGroupIdByWorktree[WT]).toBe('G0')
    expect(
      useAppStore.getState().groupsByWorktree[WT]?.find((g) => g.id === 'G1')?.activeTabId
    ).toBe(t1)
    expect(
      pairedLocalSplitLayoutStore.get(HOST_ID, WT)?.groups.map((g) => ({
        id: g.id,
        tabIds: g.tabIds
      }))
    ).toEqual([
      { id: 'G0', tabIds: [t0] },
      { id: 'G1', tabIds: [t1, tNew] }
    ])
    expect(pairedLocalSplitLayoutStore.get(HOST_ID, WT)?.activeGroupId).toBe('G0')

    // Subsequent remote frame preserves t-new in G1.
    const nextFrame = projectFrame([t0, t1, tNew])
    expect(nextFrame.layout.groups).toEqual([
      { id: 'G0', tabIds: [t0] },
      { id: 'G1', tabIds: [t1, tNew] }
    ])

    // Non-raced ordering: createTerminal resolves BEFORE frame arrives -> frame places t-late in G1.
    Object.assign(window, {
      api: {
        ...window.api,
        runtimeEnvironments: {
          call: async ({ method }: RpcCall) => {
            if (method === 'session.tabs.createTerminal') {
              return ok({ tab: { id: 't-late', leafId: LEAF_ID } })
            }
            if (method === 'session.tabs.list') {
              const projected = projectFrame([t0, t1, tNew, tLate])
              expect(projected.layout.groups).toEqual([
                { id: 'G0', tabIds: [t0] },
                { id: 'G1', tabIds: [t1, tNew, tLate] }
              ])
              drawFrameInStore(
                makeSnapshot(
                  [surface('t0', true), surface('t1'), surface('t-new'), surface('t-late')],
                  {
                    snapshotVersion: 4,
                    activeGroupId: 'G0',
                    tabGroups: [group('G0', 't0'), group('G1', 't1', 't-new', 't-late')],
                    tabGroupLayout: splitLayout
                  }
                )
              )
              return ok(
                makeSnapshot(
                  [surface('t0', true), surface('t1'), surface('t-new'), surface('t-late')],
                  {
                    snapshotVersion: 4,
                    activeGroupId: 'G0',
                    tabGroups: [group('G0', 't0'), group('G1', 't1', 't-new', 't-late')],
                    tabGroupLayout: splitLayout
                  }
                )
              )
            }
            return ok({ ok: true })
          }
        }
      }
    })
    const nonRaced = await createWebRuntimeSessionTerminalResult({
      environmentId: ENV,
      worktreeId: WT,
      targetGroupId: 'G1',
      activate: false,
      selectWorktree: false
    })
    expect(nonRaced.outcome.status).toBe('created')
    expect(tabGroupOf(tLate)).toBe('G1')
    expect(useAppStore.getState().activeGroupIdByWorktree[WT]).toBe('G0')
  } finally {
    stopRoutes()
  }
})
