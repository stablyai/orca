// Pane-tree-only records frames (split, move, equalize, close, and combined bindings) must patch
// only the affected terminal tabs without a workspace build, matching the full-recompute oracle.
import type * as RuntimeRpcCallModule from '../../rpc/calls/runtime-rpc-call'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../shared/workspace-layout/layout-owner-switch'
import { LAYOUT_CACHE_ORACLE_ENV } from '../../../../../shared/workspace-layout/layout-cache-oracle-diff'
import type { WorkspaceLayoutRecordChanges } from '../../../../../shared/workspace-layout/published-layout/workspace-layout-records'
import type { PublishedWorkspaceLayout } from '../../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import type { TerminalPaneLayoutNode } from '../../../../../shared/workspace-layout/terminal-tab-types'
import {
  bindAppLiveTabTitleStore,
  liveTabTitleStoreFor
} from '@/store/keyed-subscriptions/live-tab-title-store'
import {
  drawTabsFromMain,
  type TabsDrawnFromMain
} from '@/store/slices/tabs/tabs-drawn-from-main.test-fixture'
import { holdTabPaneTree } from '../intents/layout-owner-pane-tree-holds'
import { terminalLayoutsWithFrameBindings } from './workspace-layout-frame-bindings'
import { layoutFrameFlushPatch } from './workspace-layout-frame-builds'
import { layoutApplyTestTransport } from '../testing/layout-apply-test-transport.test-fixture'
import {
  observeLayoutFrameApply,
  type LayoutFrameApplyObservation
} from '../testing/workspace-layout-frame-apply-observer'
import { throwLayoutFrameApplyErrors } from '../testing/workspace-layout-frame-apply-check.test-fixture'

vi.mock('../../rpc/calls/runtime-rpc-call', async (importOriginal) =>
  (
    await import('../testing/layout-apply-test-transport.test-fixture')
  ).runtimeRpcClientWithLayoutApply({
    ...(await importOriginal<typeof RuntimeRpcCallModule>()),
    callRuntimeRpc: vi.fn().mockResolvedValue({ ok: true })
  })
)
vi.mock('@/runtime/workspace-layout/frames/runtime-layout-client', async (importOriginal) =>
  (
    await import('../testing/layout-apply-test-transport.test-fixture')
  ).runtimeLayoutClientWithTestFrames(await importOriginal())
)
vi.mock('@/store/index', async () => {
  const { createTestStore } = await import('@/store/testing/app-store-test-fixture')
  return { useAppStore: createTestStore() }
})

const { useAppStore: store } = await import('@/store/index')
bindAppLiveTabTitleStore(store)

const WT = 'repo-1::/work/feature'
const LEAF_A = '00000000-0000-4000-8000-000000000011'
const LEAF_B = '00000000-0000-4000-8000-000000000022'

const leaf = (leafId: string): TerminalPaneLayoutNode => ({ type: 'leaf', leafId })
const split = (
  first: TerminalPaneLayoutNode,
  second: TerminalPaneLayoutNode,
  direction: 'vertical' | 'horizontal' = 'vertical',
  ratio = 0.5
): TerminalPaneLayoutNode => ({ type: 'split', direction, ratio, first, second })

describe.runIf(ORCA_LAYOUT_OWNER_IS_MAIN)('pane-tree-only layout frame fast path', () => {
  let main: TabsDrawnFromMain | undefined
  let seq = 2000
  const errors: string[] = []
  const onError = (error: unknown) => errors.push(String(error))
  const observations: LayoutFrameApplyObservation[] = []

  beforeEach(() => {
    vi.stubEnv(LAYOUT_CACHE_ORACLE_ENV, '1')
    vi.stubGlobal('window', { api: { worktrees: { updateMeta: vi.fn() }, ui: { set: vi.fn() } } })
    errors.length = 0
    process.on('uncaughtException', onError)
    store.setState(store.getInitialState(), true)
    store.setState({ activeWorktreeId: WT })
    observations.length = 0
    observeLayoutFrameApply((observation) => {
      observations.push(observation)
      throwLayoutFrameApplyErrors(observation)
    })
  })

  afterEach(() => {
    process.off('uncaughtException', onError)
    main?.close()
    main = undefined
    observeLayoutFrameApply(null)
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  async function seedTwoTerminals(): Promise<{ tab1Id: string; tab2Id: string; tab1Leaf: string }> {
    const tab1 = store.getState().createTab(WT)
    const tab2 = store.getState().createTab(WT)
    store.getState().setTabLayout(tab1.id, {
      root: leaf(LEAF_A),
      activeLeafId: LEAF_A,
      expandedLeafId: null,
      ptyIdsByLeafId: { [LEAF_A]: 'pty-a' }
    })
    store.getState().updateTabPtyId(tab1.id, 'pty-a')
    main = await drawTabsFromMain({
      getState: () => store.getState(),
      setState: (patch) => store.setState(patch),
      subscribe: (listener) => store.subscribe(listener)
    })
    await main.settle()
    observations.length = 0
    return { tab1Id: tab1.id, tab2Id: tab2.id, tab1Leaf: LEAF_A }
  }

  async function emitRecords(
    changes: WorkspaceLayoutRecordChanges
  ): Promise<LayoutFrameApplyObservation> {
    seq += 1
    layoutApplyTestTransport.emitFrame({
      type: 'records',
      epoch: 'layout-apply-test-epoch',
      seq,
      workspaces: [{ key: WT, change: 'records', ...changes }]
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    const last = observations.at(-1)
    if (!last) {
      throw new Error('expected layout frame flush observation')
    }
    return last
  }

  it('fast-paths split, bind, move, equalize, and close frames without a workspace build', async () => {
    const { tab1Id, tab2Id } = await seedTwoTerminals()
    const untouchedTab2Layout = store.getState().terminalLayoutsByTabId[tab2Id]

    // 1. Split: A -> split(A, B)
    const splitRoot = split(leaf(LEAF_A), leaf(LEAF_B), 'vertical', 0.5)
    const splitObs = await emitRecords({
      paneTrees: {
        set: [
          {
            tabId: tab1Id,
            root: splitRoot,
            panes: [{ leafId: LEAF_A }, { leafId: LEAF_B }]
          }
        ]
      }
    })
    expect(splitObs.fullBuilt).toEqual([])
    expect(splitObs.workspaceBuilt).toEqual([])
    expect(store.getState().terminalLayoutsByTabId[tab1Id]?.root).toEqual(splitRoot)
    expect(store.getState().terminalLayoutsByTabId[tab2Id]).toBe(untouchedTab2Layout)

    // 2. Bind new pane B + focus & expand A + attach local scrollback to both leaves
    const bindObs = await emitRecords({
      bindings: { set: [{ leafId: LEAF_B, ptyId: 'pty-b' }] }
    })
    expect(bindObs.workspaceBuilt).toEqual([])
    store.getState().updateTabPtyId(tab1Id, 'pty-b')
    store.getState().setTabLayout(tab1Id, {
      ...store.getState().terminalLayoutsByTabId[tab1Id]!,
      activeLeafId: LEAF_A,
      expandedLeafId: LEAF_A
    })
    store.getState().setTabLocalOnlyScrollback(tab1Id, { [LEAF_A]: 'drop-a', [LEAF_B]: 'keep-b' })
    expect(store.getState().tabsByWorktree[WT]?.find((t) => t.id === tab1Id)?.ptyId).toBe('pty-a')

    // 3. Move: swap order to split(B, A) horizontal
    const movedRoot = split(leaf(LEAF_B), leaf(LEAF_A), 'horizontal', 0.35)
    const moveObs = await emitRecords({
      paneTrees: {
        set: [
          {
            tabId: tab1Id,
            root: movedRoot,
            panes: [{ leafId: LEAF_B }, { leafId: LEAF_A }]
          }
        ]
      }
    })
    expect(moveObs.workspaceBuilt).toEqual([])
    expect(store.getState().terminalLayoutsByTabId[tab1Id]?.root).toEqual(movedRoot)
    expect(store.getState().terminalLayoutsByTabId[tab1Id]?.activeLeafId).toBe(LEAF_A)

    // 4. Equalize: ratio 0.35 -> 0.5
    const equalizedRoot = split(leaf(LEAF_B), leaf(LEAF_A), 'horizontal', 0.5)
    const eqObs = await emitRecords({
      paneTrees: {
        set: [
          {
            tabId: tab1Id,
            root: equalizedRoot,
            panes: [{ leafId: LEAF_B }, { leafId: LEAF_A }]
          }
        ]
      }
    })
    expect(eqObs.workspaceBuilt).toEqual([])
    expect(store.getState().terminalLayoutsByTabId[tab1Id]?.root).toEqual(equalizedRoot)

    // 5. Close focused & expanded pane A (holding row.ptyId='pty-a'): retires pty-a, scrollback[A], row.ptyId -> null, activeLeafId -> B, expandedLeafId -> null
    const closeObs = await emitRecords({
      paneTrees: {
        set: [{ tabId: tab1Id, root: leaf(LEAF_B), panes: [{ leafId: LEAF_B }] }]
      },
      bindings: { removed: [LEAF_A] }
    })
    expect(closeObs.workspaceBuilt).toEqual([])
    expect(store.getState().terminalLayoutsByTabId[tab1Id]).toEqual({
      root: leaf(LEAF_B),
      activeLeafId: LEAF_B,
      expandedLeafId: null,
      ptyIdsByLeafId: { [LEAF_B]: 'pty-b' }
    })
    expect(store.getState().ptyIdsByTabId[tab1Id]).toEqual(['pty-b'])
    expect(store.getState().localOnlyScrollbackByTabId[tab1Id]).toEqual({ [LEAF_B]: 'keep-b' })
    expect(store.getState().tabsByWorktree[WT]?.find((t) => t.id === tab1Id)?.ptyId).toBeNull()
    expect(store.getState().terminalLayoutsByTabId[tab2Id]).toBe(untouchedTab2Layout)
    expect(errors).toEqual([])
  })

  it('handles coalesced paneTrees + bindings, custom/synthetic titles, chatLeafId, and liveTitle transitions', async () => {
    const { tab1Id } = await seedTwoTerminals()

    // Coalesce split paneTrees.set + bindings.set in the same microtask before flush.
    const splitRoot = split(leaf(LEAF_A), leaf(LEAF_B))
    seq += 1
    layoutApplyTestTransport.emitFrame({
      type: 'records',
      epoch: 'layout-apply-test-epoch',
      seq,
      workspaces: [
        {
          key: WT,
          change: 'records',
          paneTrees: {
            set: [
              {
                tabId: tab1Id,
                root: splitRoot,
                chatLeafId: LEAF_A,
                panes: [
                  { leafId: LEAF_A, title: 'Build', liveTitle: 'vim' },
                  { leafId: LEAF_B, title: 'Terminal 1', liveTitle: 'zsh' }
                ]
              }
            ]
          }
        }
      ]
    })
    seq += 1
    layoutApplyTestTransport.emitFrame({
      type: 'records',
      epoch: 'layout-apply-test-epoch',
      seq,
      workspaces: [
        {
          key: WT,
          change: 'records',
          bindings: { set: [{ leafId: LEAF_B, ptyId: 'pty-b' }] }
        }
      ]
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    const splitObs = observations.at(-1)!
    expect(splitObs.workspaceBuilt).toEqual([])
    expect(store.getState().terminalLayoutsByTabId[tab1Id]).toEqual({
      root: splitRoot,
      activeLeafId: LEAF_A,
      expandedLeafId: null,
      chatLeafId: LEAF_A,
      ptyIdsByLeafId: { [LEAF_A]: 'pty-a', [LEAF_B]: 'pty-b' },
      titlesByLeafId: { [LEAF_A]: 'Build', [LEAF_B]: 'Terminal 1' }
    })
    expect(liveTabTitleStoreFor(store).terminalTitles.get(tab1Id)).toBe('vim')

    // Closing focused pane A switches liveTitle to surviving pane B ('zsh') and strips synthetic single-pane title 'Terminal 1'.
    const closeObs = await emitRecords({
      paneTrees: {
        set: [
          {
            tabId: tab1Id,
            root: leaf(LEAF_B),
            panes: [{ leafId: LEAF_B, title: 'Terminal 1', liveTitle: 'zsh' }]
          }
        ]
      },
      bindings: { removed: [LEAF_A] }
    })
    expect(closeObs.workspaceBuilt).toEqual([])
    expect(store.getState().terminalLayoutsByTabId[tab1Id]).toEqual({
      root: leaf(LEAF_B),
      activeLeafId: LEAF_B,
      expandedLeafId: null,
      ptyIdsByLeafId: { [LEAF_B]: 'pty-b' }
    })
    expect(liveTabTitleStoreFor(store).terminalTitles.get(tab1Id)).toBe('zsh')
    expect(errors).toEqual([])
  })

  it('respects held pane trees, rebinds paired-server rows on close, and falls back when direct patching is unsafe', async () => {
    const { tab1Id } = await seedTwoTerminals()

    // Held pane tree: fast path keeps local layout while held; releasing redraws main's tree.
    const release = holdTabPaneTree(tab1Id)
    const splitRoot = split(leaf(LEAF_A), leaf(LEAF_B))
    const heldObs = await emitRecords({
      paneTrees: {
        set: [
          {
            tabId: tab1Id,
            root: splitRoot,
            panes: [{ leafId: LEAF_A }, { leafId: LEAF_B }]
          }
        ]
      }
    })
    expect(heldObs.workspaceBuilt).toEqual([])
    expect(store.getState().terminalLayoutsByTabId[tab1Id]?.root).toEqual(leaf(LEAF_A))

    release()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(store.getState().terminalLayoutsByTabId[tab1Id]?.root).toEqual(splitRoot)
    expect(errors).toEqual([])

    // Changing a tab that carries persisted scrollback buffers falls back to workspaceBuilt so pruning runs.
    store.getState().setTabLayout(tab1Id, {
      ...store.getState().terminalLayoutsByTabId[tab1Id]!,
      buffersByLeafId: { [LEAF_A]: 'saved output' }
    })
    const bufFallbackObs = await emitRecords({
      paneTrees: {
        set: [
          {
            tabId: tab1Id,
            root: split(leaf(LEAF_B), leaf(LEAF_A)),
            panes: [{ leafId: LEAF_B }, { leafId: LEAF_A }]
          }
        ]
      }
    })
    expect(bufFallbackObs.workspaceBuilt).toEqual([WT])
    expect(errors).toEqual([])

    // Duplicate PTYs and non-UUID leafIds refuse direct projection and trigger workspaceBuilt fallback.
    const baseState = store.getState()
    const makeFrame = (
      root: TerminalPaneLayoutNode,
      panes: NonNullable<PublishedWorkspaceLayout['tabs'][number]['terminal']>['panes']
    ): PublishedWorkspaceLayout => ({
      worktreeId: WT,
      groups: [{ id: 'g1', tabIds: [tab1Id] }],
      groupLayout: { type: 'leaf', groupId: 'g1' },
      tabs: [
        {
          id: tab1Id,
          entityId: tab1Id,
          kind: 'terminal',
          executionHostId: 'local',
          createdAt: 1,
          customTitle: null,
          color: null,
          terminal: { root, panes }
        }
      ],
      editorFiles: [],
      browserTabs: []
    })
    expect(
      terminalLayoutsWithFrameBindings(
        baseState,
        baseState.terminalLayoutsByTabId,
        WT,
        makeFrame(splitRoot, [
          { leafId: LEAF_A, ptyId: 'pty-dup' },
          { leafId: LEAF_B, ptyId: 'pty-dup' }
        ])
      )
    ).toBeNull()
    expect(
      terminalLayoutsWithFrameBindings(
        baseState,
        baseState.terminalLayoutsByTabId,
        WT,
        makeFrame(leaf('legacy-pane-1'), [{ leafId: 'legacy-pane-1' }])
      )
    ).toBeNull()

    // Paired server (bindsRows: true) closePane retires closed pane A and rebinds row.ptyId to surviving pane B.
    const closedFrame = makeFrame(leaf(LEAF_B), [{ leafId: LEAF_B, ptyId: 'pty-b' }])
    const workspaceBuilt: string[] = []
    const pairedPatch = layoutFrameFlushPatch(
      {
        ...baseState,
        ptyIdsByTabId: { ...baseState.ptyIdsByTabId, [tab1Id]: ['pty-a', 'pty-b'] },
        terminalLayoutsByTabId: {
          ...baseState.terminalLayoutsByTabId,
          [tab1Id]: {
            root: splitRoot,
            activeLeafId: LEAF_A,
            expandedLeafId: null,
            ptyIdsByLeafId: { [LEAF_A]: 'pty-a', [LEAF_B]: 'pty-b' }
          }
        }
      },
      { [WT]: closedFrame },
      { fullBuilt: [], workspaceBuilt, rebound: [WT] },
      {
        keepsTerminalLayout: () => false,
        newRowFields: () => null,
        held: { isTabHeld: () => false, isGroupLayoutHeld: () => false },
        hidesHosted: 'desktopOnly',
        bindsRows: true
      }
    )
    expect(workspaceBuilt).toEqual([])
    expect(pairedPatch.tabsByWorktree?.[WT]?.find((t) => t.id === tab1Id)?.ptyId).toBe('pty-b')
    expect(pairedPatch.ptyIdsByTabId?.[tab1Id]).toEqual(['pty-b'])
    expect(pairedPatch.terminalLayoutsByTabId?.[tab1Id]).toEqual({
      root: leaf(LEAF_B),
      activeLeafId: LEAF_B,
      expandedLeafId: null,
      ptyIdsByLeafId: { [LEAF_B]: 'pty-b' }
    })
  })
})
