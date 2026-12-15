import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { LAYOUT_CACHE_ORACLE_ENV } from '../../../../../shared/workspace-layout/layout-cache-oracle-diff'
import type { TerminalPaneLayoutNode } from '../../../../../shared/workspace-layout/terminal-tab-types'
import { collectTabPtyIds } from '@/components/terminal/tab-lifecycle/terminal-close-ptys'
import { holdDrawnTabs } from '../intents/layout-owner-drawn-tab-holds'
import { holdTabPaneTree } from '../intents/layout-owner-pane-tree-holds'
import {
  WT,
  TAB_ID,
  LEAF_A,
  LEAF_B,
  SINGLE_ROOT,
  makeLayout,
  flushMicrotasks,
  setupFrames,
  setupLocal
} from './local-pty-retirement.test-fixture'
const pane = (ptyId: string, ptyGeneration: number) => ({ leafId: LEAF_A, ptyId, ptyGeneration })
const REMOTE_WT = 'remote-env-1::/work/remote'
const SPLIT_ROOT: TerminalPaneLayoutNode = {
  type: 'split',
  direction: 'vertical',
  ratio: 0.5,
  first: { type: 'leaf', leafId: LEAF_A },
  second: { type: 'leaf', leafId: LEAF_B }
}
describe('local replaced PTY retirement on workspace layout frame sync', () => {
  const oracleErrors: string[] = []
  const onError = (error: unknown) => oracleErrors.push(String(error))
  beforeEach(() => {
    vi.stubEnv(LAYOUT_CACHE_ORACLE_ENV, '1')
    oracleErrors.length = 0
    process.on('uncaughtException', onError)
  })
  afterEach(() => {
    process.off('uncaughtException', onError)
    vi.unstubAllEnvs()
    expect(oracleErrors).toEqual([])
  })
  it('retires replaced local PTY on direct replacement, keeps scrollback/startup, and passes close check after attach', async () => {
    const { store, check, bind, init } = setupLocal([pane('pty-old', 1)])
    await init()
    store.getState().updateTabPtyId(TAB_ID, 'pty-old')
    const scrollback = { [LEAF_A]: 'saved-scrollback' }
    const pendingStartup = { command: 'echo ok' }
    store.setState({
      localOnlyScrollbackByTabId: { [TAB_ID]: scrollback },
      pendingStartupByTabId: { [TAB_ID]: pendingStartup }
    })
    check.forgetBuilds()
    await bind(2, [pane('pty-new', 2)])
    expect(check.fullBuilt).toEqual([])
    expect(check.workspaceBuilt).toEqual([])
    expect(check.failures).toEqual([])
    const afterFrame = store.getState()
    expect(afterFrame.terminalLayoutsByTabId[TAB_ID]?.ptyIdsByLeafId).toEqual({
      [LEAF_A]: 'pty-new'
    })
    expect(afterFrame.ptyIdsByTabId[TAB_ID]).toEqual([])
    expect(afterFrame.tabsByWorktree[WT]?.[0]?.ptyId).toBeNull()
    expect(afterFrame.localOnlyScrollbackByTabId[TAB_ID]).toBe(scrollback)
    expect(afterFrame.pendingStartupByTabId[TAB_ID]).toBe(pendingStartup)
    const { tabsByWorktree: tabsRef, ptyIdsByTabId: ptyIdsRef } = afterFrame
    await bind(3, [pane('pty-new', 2)])
    expect(store.getState().tabsByWorktree).toBe(tabsRef)
    expect(store.getState().ptyIdsByTabId).toBe(ptyIdsRef)
    store.getState().updateTabPtyId(TAB_ID, 'pty-new')
    const afterAttach = store.getState()
    expect(afterAttach.ptyIdsByTabId[TAB_ID]).toEqual(['pty-new'])
    expect(afterAttach.tabsByWorktree[WT]?.[0]?.ptyId).toBe('pty-new')
    const ptyIds = collectTabPtyIds(afterAttach, TAB_ID)
    const bindings = afterAttach.terminalLayoutsByTabId[TAB_ID]?.ptyIdsByLeafId ?? {}
    expect(ptyIds).toEqual(['pty-new'])
    expect(ptyIds.some((id) => !Object.values(bindings).includes(id))).toBe(false)
  })
  it('retires across gapped unbound/starting frames and on workspace-rebuild and forced full-rebuild paths', async () => {
    const { store, check, emit, records, bind, init } = setupLocal([pane('pty-1', 1)])
    await init()
    store.getState().updateTabPtyId(TAB_ID, 'pty-1')
    await bind(2, [{ leafId: LEAF_A, ptyGeneration: 2 }])
    expect(store.getState().ptyIdsByTabId[TAB_ID]).toEqual(['pty-1'])
    expect(store.getState().tabsByWorktree[WT]?.[0]?.ptyId).toBe('pty-1')
    await bind(3, [{ leafId: LEAF_A, status: 'starting', ptyGeneration: 2 }])
    expect(store.getState().ptyIdsByTabId[TAB_ID]).toEqual(['pty-1'])
    await bind(4, [pane('pty-2', 3)])
    expect(store.getState().ptyIdsByTabId[TAB_ID]).toEqual([])
    expect(store.getState().tabsByWorktree[WT]?.[0]?.ptyId).toBeNull()
    store.getState().updateTabPtyId(TAB_ID, 'pty-2')
    expect(store.getState().ptyIdsByTabId[TAB_ID]).toEqual(['pty-2'])
    // Workspace rebuild path (tab metadata change + binding replacement).
    check.forgetBuilds()
    await records(5, {
      tabs: { set: [{ ...makeLayout(WT, [], { color: '#ff0000' }).tabs[0]!, terminal: {} }] },
      bindings: { set: [pane('pty-3', 4)] }
    })
    expect(check.workspaceBuilt).toContain(WT)
    expect(store.getState().ptyIdsByTabId[TAB_ID]).toEqual([])
    expect(store.getState().tabsByWorktree[WT]?.[0]?.ptyId).toBeNull()
    store.getState().updateTabPtyId(TAB_ID, 'pty-3')
    // Forced full rebuild path (workspace frame).
    check.forgetBuilds()
    await emit({
      type: 'workspace',
      key: WT,
      seq: 6,
      layout: makeLayout(WT, [pane('pty-4', 5)], { color: '#ff0000' })
    })
    expect(check.fullBuilt).toContain(WT)
    expect(store.getState().ptyIdsByTabId[TAB_ID]).toEqual([])
    expect(store.getState().tabsByWorktree[WT]?.[0]?.ptyId).toBeNull()
    expect(check.failures).toEqual([])
  })
  it('preserves a newer local optimistic bind B across a still-A frame and subsequent echo B, plus unrelated local ids', async () => {
    const { store, check, records, bind, init } = setupLocal([pane('pty-a', 1)])
    await init()
    store.getState().updateTabPtyId(TAB_ID, 'pty-a')
    store.getState().updateTabPtyId(TAB_ID, 'pty-b', 'pty-a')
    const layout = store.getState().terminalLayoutsByTabId[TAB_ID]!
    store.getState().setTabLayout(TAB_ID, { ...layout, ptyIdsByLeafId: { [LEAF_A]: 'pty-b' } })
    // Main emits a still-A frame (live title change while still on A/gen 1).
    await records(2, {
      paneTrees: {
        set: [{ tabId: TAB_ID, root: SINGLE_ROOT, panes: [{ leafId: LEAF_A, liveTitle: 'busy' }] }]
      }
    })
    expect(store.getState().ptyIdsByTabId[TAB_ID]).toEqual(['pty-b'])
    expect(store.getState().tabsByWorktree[WT]?.[0]?.ptyId).toBe('pty-b')
    // Main later echoes B/gen 2: retires only A (not B); B stays untouched with no extra mutations.
    const { ptyIdsByTabId: ptyIdsBeforeEcho, tabsByWorktree: tabsBeforeEcho } = store.getState()
    await bind(3, [pane('pty-b', 2)])
    expect(store.getState().ptyIdsByTabId[TAB_ID]).toEqual(['pty-b'])
    expect(store.getState().tabsByWorktree[WT]?.[0]?.ptyId).toBe('pty-b')
    expect(store.getState().ptyIdsByTabId).toBe(ptyIdsBeforeEcho)
    expect(store.getState().tabsByWorktree).toBe(tabsBeforeEcho)
    // Unrelated local id survives when B is replaced by C/gen 3 and becomes the row survivor.
    store.getState().updateTabPtyId(TAB_ID, 'pty-local-extra')
    await bind(4, [pane('pty-c', 3)])
    expect(store.getState().ptyIdsByTabId[TAB_ID]).toEqual(['pty-local-extra'])
    expect(store.getState().tabsByWorktree[WT]?.[0]?.ptyId).toBe('pty-local-extra')
    expect(check.failures).toEqual([])
  })
  it('keeps live split siblings, falls back tab.ptyId to survivor, and preserves swapped or moved ids across sibling leaves', async () => {
    const { store, check, bind, init } = setupLocal(
      [pane('pty-a', 1), { leafId: LEAF_B, ptyId: 'pty-b', ptyGeneration: 1 }],
      SPLIT_ROOT
    )
    await init()
    store.getState().updateTabPtyId(TAB_ID, 'pty-a')
    store.getState().updateTabPtyId(TAB_ID, 'pty-b')
    expect(store.getState().tabsByWorktree[WT]?.[0]?.ptyId).toBe('pty-a')
    await bind(2, [pane('pty-a2', 2)])
    expect(store.getState().ptyIdsByTabId[TAB_ID]).toEqual(['pty-b'])
    expect(store.getState().tabsByWorktree[WT]?.[0]?.ptyId).toBe('pty-b')
    store.getState().updateTabPtyId(TAB_ID, 'pty-a2')
    expect(store.getState().ptyIdsByTabId[TAB_ID]).toEqual(['pty-b', 'pty-a2'])
    // Swap pty-a2 and pty-b across sibling leaves: both remain bound, so neither retires.
    const { ptyIdsByTabId: ptyIdsBeforeSwap, tabsByWorktree: tabsBeforeSwap } = store.getState()
    await bind(3, [pane('pty-b', 3), { leafId: LEAF_B, ptyId: 'pty-a2', ptyGeneration: 3 }])
    expect(store.getState().ptyIdsByTabId).toBe(ptyIdsBeforeSwap)
    expect(store.getState().tabsByWorktree).toBe(tabsBeforeSwap)
    // Move pty-a2 to LEAF_A while LEAF_B gets pty-c: pty-a2 survives, pty-b retires.
    await bind(4, [pane('pty-a2', 4), { leafId: LEAF_B, ptyId: 'pty-c', ptyGeneration: 4 }])
    expect(store.getState().ptyIdsByTabId[TAB_ID]).toEqual(['pty-a2'])
    expect(store.getState().tabsByWorktree[WT]?.[0]?.ptyId).toBe('pty-a2')
    expect(check.failures).toEqual([])
  })
  it('defers retirement for held tabs until redraw on release', async () => {
    const { store, check, bind, init } = setupLocal([pane('pty-old', 1)])
    await init()
    store.getState().updateTabPtyId(TAB_ID, 'pty-old')
    const releasePaneTree = holdTabPaneTree(TAB_ID)
    const releaseDrawn = holdDrawnTabs([{ workspace: WT, ids: [TAB_ID] }])
    try {
      await bind(2, [pane('pty-new', 2)])
      expect(store.getState().ptyIdsByTabId[TAB_ID]).toEqual(['pty-old'])
      expect(store.getState().tabsByWorktree[WT]?.[0]?.ptyId).toBe('pty-old')
      releaseDrawn()
      await flushMicrotasks()
      expect(store.getState().ptyIdsByTabId[TAB_ID]).toEqual(['pty-old'])
      releasePaneTree()
      await flushMicrotasks()
      expect(store.getState().ptyIdsByTabId[TAB_ID]).toEqual([])
      expect(store.getState().tabsByWorktree[WT]?.[0]?.ptyId).toBeNull()
      expect(check.failures).toEqual([])
    } finally {
      releaseDrawn()
      releasePaneTree()
    }
  })
  it.each(['plain', 'reorder', 'held'])('retires both attached predecessors (%s)', async (mode) => {
    const { store, emit, bind, records } = setupLocal([])
    const layout = makeLayout(WT, [pane('a', 1)])
    const other = 'tab-2'
    const tab = makeLayout(WT, [], { root: { type: 'leaf', leafId: LEAF_B } }).tabs[0]!
    layout.tabs.push({ ...tab, id: other, entityId: other })
    await emit({ type: 'snapshot', epoch: 'epoch-1', seq: 1, workspaces: [{ key: WT, layout }] })
    const attach = (id: string) => store.getState().updateTabPtyId(TAB_ID, id)
    attach('a')
    attach('b')
    const release = mode === 'held' ? holdTabPaneTree(TAB_ID) : undefined
    try {
      const first = bind(2, [pane('b', 2)])
      if (release) {
        await first
      }
      const tabs = mode === 'plain' ? undefined : { order: [other, TAB_ID] }
      await Promise.all([first, records(3, { tabs, bindings: { set: [pane('c', 3)] } })])
    } finally {
      release?.()
    }
    await flushMicrotasks()
    attach('c')
    expect(store.getState().ptyIdsByTabId[TAB_ID]).toEqual(['c'])
  })
  it('retires the first replacement after repeated start', async () => {
    const { store, init, sync, bind } = setupLocal([pane('a', 1)])
    await init()
    store.getState().updateTabPtyId(TAB_ID, 'a')
    sync.start()
    await bind(2, [pane('b', 2)])
    expect(store.getState().ptyIdsByTabId[TAB_ID]).toEqual([])
  })
  it.each([
    ['epoch-1', false, []],
    ['epoch-2', false, ['a']],
    ['epoch-1', true, []],
    ['epoch-2', true, ['a', 'b']]
  ] as const)('resubscribes in %s with held=%s', async (epoch, held, expected) => {
    const { store, init, status, emit, bind } = setupLocal([pane('a', 1)])
    await init()
    store.getState().updateTabPtyId(TAB_ID, 'a')
    const release = held ? holdTabPaneTree(TAB_ID) : undefined
    if (release) {
      onTestFinished(release)
      store.getState().updateTabPtyId(TAB_ID, 'b')
      await bind(2, [pane('b', 2)])
      await bind(3, [pane('c', 3)])
    }
    status({ state: 'lost' })
    status({ state: 'connecting' })
    const layout = makeLayout(WT, [held ? pane('c', 3) : pane('b', 2)])
    await emit({ type: 'snapshot', epoch, seq: held ? 4 : 2, workspaces: [{ key: WT, layout }] })
    release?.()
    await flushMicrotasks()
    expect(store.getState().ptyIdsByTabId[TAB_ID]).toEqual(expected)
  })
  it('handles same-id generation bump, missing generation, sleeping pane, epoch/release reset, and leaves paired projection unchanged', async () => {
    const { store, check, sync, emit, bind, init } = setupLocal([pane('pty-a', 1)])
    await init()
    store.getState().updateTabPtyId(TAB_ID, 'pty-a')
    const { ptyIdsByTabId: ptyIdsRef, tabsByWorktree: tabsRef } = store.getState()
    await bind(2, [pane('pty-a', 2)])
    expect(store.getState().ptyIdsByTabId).toBe(ptyIdsRef)
    expect(store.getState().tabsByWorktree).toBe(tabsRef)
    // Equal generation after the same-id bump is not strictly increasing (baseline advanced to 2).
    await bind(3, [pane('pty-same-gen', 2)])
    expect(store.getState().ptyIdsByTabId[TAB_ID]).toEqual(['pty-a'])
    expect(store.getState().tabsByWorktree[WT]?.[0]?.ptyId).toBe('pty-a')
    await bind(4, [{ leafId: LEAF_A, ptyId: 'pty-no-gen' }])
    expect(store.getState().ptyIdsByTabId[TAB_ID]).toEqual(['pty-a'])
    await bind(5, [{ leafId: LEAF_A, ptyId: 'pty-sleep', status: 'sleeping', ptyGeneration: 3 }])
    expect(store.getState().ptyIdsByTabId[TAB_ID]).toEqual(['pty-a'])
    const layout2 = makeLayout(WT, [pane('pty-epoch2', 4)])
    const workspaces = [{ key: WT, layout: layout2 }]
    await emit({ type: 'snapshot', epoch: 'epoch-2', seq: 1, workspaces })
    expect(store.getState().ptyIdsByTabId[TAB_ID]).toEqual(['pty-a'])
    store.getState().updateTabPtyId(TAB_ID, 'pty-epoch2', 'pty-a')
    await bind(1, [pane('pty-epoch3', 5)], 'epoch-3')
    expect(store.getState().ptyIdsByTabId[TAB_ID]).toEqual(['pty-epoch2'])
    expect(store.getState().tabsByWorktree[WT]?.[0]?.ptyId).toBe('pty-epoch2')
    store.getState().updateTabPtyId(TAB_ID, 'pty-epoch3', 'pty-epoch2')
    sync.release()
    await bind(2, [pane('pty-after-release', 6)], 'epoch-3')
    expect(store.getState().ptyIdsByTabId[TAB_ID]).toEqual(['pty-epoch3'])
    expect(store.getState().tabsByWorktree[WT]?.[0]?.ptyId).toBe('pty-epoch3')
    store.getState().updateTabPtyId(TAB_ID, 'pty-after-release', 'pty-epoch3')
    await bind(3, [pane('pty-final', 7)], 'epoch-3')
    expect(store.getState().ptyIdsByTabId[TAB_ID]).toEqual([])
    expect(store.getState().tabsByWorktree[WT]?.[0]?.ptyId).toBeNull()
    expect(check.failures).toEqual([])
    const key = REMOTE_WT
    const remote = setupFrames(key, {
      target: { kind: 'environment', environmentId: 'env-1' },
      draws: () => (id) => id === key
    })
    const epoch = 'remote-1'
    const layout = makeLayout(key, [pane('remote:env-1:h1', 1)], {
      executionHostId: 'runtime:env-1'
    })
    await remote.emit({ type: 'snapshot', epoch, seq: 1, workspaces: [{ key, layout }] })
    const expectRemote = (id: string) => {
      expect(remote.store.getState().ptyIdsByTabId[TAB_ID]).toEqual([id])
      expect(remote.store.getState().tabsByWorktree[key]?.[0]?.ptyId).toBe(id)
    }
    expectRemote('remote:env-1:h1')
    await remote.bind(2, [pane('remote:env-1:h2', 2)], epoch)
    expectRemote('remote:env-1:h2')
  })
})
