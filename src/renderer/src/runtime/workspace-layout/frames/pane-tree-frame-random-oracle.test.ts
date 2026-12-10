// Seeded random pane-tree, binding and live-title frames, mixed with window-local focus, scrollback
// and row-terminal changes: every flush must match the full-recompute oracle.
import type * as RuntimeRpcCallModule from '../../rpc/calls/runtime-rpc-call'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../shared/workspace-layout/layout-owner-switch'
import { LAYOUT_CACHE_ORACLE_ENV } from '../../../../../shared/workspace-layout/layout-cache-oracle-diff'
import type { WorkspaceLayoutRecordChange } from '../../../../../shared/workspace-layout/published-layout/workspace-layout-records'
import type { TerminalPaneLayoutNode } from '../../../../../shared/workspace-layout/terminal-tab-types'
import { bindAppLiveTabTitleStore } from '@/store/keyed-subscriptions/live-tab-title-store'
import {
  drawTabsFromMain,
  type TabsDrawnFromMain
} from '@/store/slices/tabs/tabs-drawn-from-main.test-fixture'
import { layoutApplyTestTransport } from '../testing/layout-apply-test-transport.test-fixture'
import { observeLayoutFrameApply } from '../testing/workspace-layout-frame-apply-observer'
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

type Node = TerminalPaneLayoutNode
type Pane = { leafId: string; ptyId?: string; title?: string; liveTitle?: string }
type Tree = { root: Node; panes: Map<string, Pane>; chatLeafId?: string }

const WT = 'repo-1::/work/feature'
const SEEDS = [1, 3, 4, 6, 9, 12]
const STEPS = 30

const leafId = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const leaf = (id: string): Node => ({ type: 'leaf', leafId: id })
const leaves = (node: Node): string[] =>
  node.type === 'leaf' ? [node.leafId] : [...leaves(node.first), ...leaves(node.second)]
const mapLeaves = (node: Node, map: (id: string) => Node): Node =>
  node.type === 'leaf'
    ? map(node.leafId)
    : { ...node, first: mapLeaves(node.first, map), second: mapLeaves(node.second, map) }
function withoutLeaf(node: Node, id: string): Node | null {
  if (node.type === 'leaf') {
    return node.leafId === id ? null : node
  }
  const first = withoutLeaf(node.first, id)
  const second = withoutLeaf(node.second, id)
  return first && second ? { ...node, first, second } : (first ?? second)
}

describe.runIf(ORCA_LAYOUT_OWNER_IS_MAIN)('pane-tree frames match the full build', () => {
  let main: TabsDrawnFromMain | undefined
  let seq = 5000
  const errors: string[] = []
  const onError = (error: unknown) => errors.push(String(error))

  beforeEach(() => {
    vi.stubEnv(LAYOUT_CACHE_ORACLE_ENV, '1')
    vi.stubGlobal('window', { api: { worktrees: { updateMeta: vi.fn() }, ui: { set: vi.fn() } } })
    errors.length = 0
    process.on('uncaughtException', onError)
    store.setState(store.getInitialState(), true)
    store.setState({ activeWorktreeId: WT })
    observeLayoutFrameApply(throwLayoutFrameApplyErrors)
  })

  afterEach(() => {
    process.off('uncaughtException', onError)
    main?.close()
    main = undefined
    observeLayoutFrameApply(null)
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  const emit = (
    change: Omit<Extract<WorkspaceLayoutRecordChange, { change: 'records' }>, 'key' | 'change'>
  ) => {
    seq += 1
    layoutApplyTestTransport.emitFrame({
      type: 'records',
      epoch: 'layout-apply-test-epoch',
      seq,
      workspaces: [{ key: WT, change: 'records', ...change }]
    })
  }

  it.each(SEEDS)('seed %i', async (seed) => {
    let state = seed * 9301 + 49297
    const rnd = (): number => (state = (state * 1103515245 + 12345) % 2147483648) / 2147483648
    const pick = <T>(items: readonly T[]): T => items[Math.floor(rnd() * items.length)]!
    let nextLeaf = 100
    let nextPty = 0

    const tab1 = store.getState().createTab(WT)
    const tab2 = store.getState().createTab(WT)
    const first = leafId(11)
    store.getState().setTabLayout(tab1.id, {
      root: leaf(first),
      activeLeafId: first,
      expandedLeafId: null,
      ptyIdsByLeafId: { [first]: 'pty-a' }
    })
    store.getState().updateTabPtyId(tab1.id, 'pty-a')
    main = await drawTabsFromMain({
      getState: () => store.getState(),
      setState: (patch) => store.setState(patch),
      subscribe: (listener) => store.subscribe(listener)
    })
    await main.settle()

    const second = leafId(++nextLeaf)
    const trees = new Map<string, Tree>([
      [
        tab1.id,
        { root: leaf(first), panes: new Map([[first, { leafId: first, ptyId: 'pty-a' }]]) }
      ],
      [tab2.id, { root: leaf(second), panes: new Map([[second, { leafId: second }]]) }]
    ])
    const treeOf = (tabId: string) => {
      const tree = trees.get(tabId)!
      return {
        tabId,
        root: tree.root,
        ...(tree.chatLeafId ? { chatLeafId: tree.chatLeafId } : {}),
        panes: leaves(tree.root).map((id) => ({ ...tree.panes.get(id)! }))
      }
    }
    const sendTree = (tabId: string) => emit({ paneTrees: { set: [treeOf(tabId)] } })
    const shownLeaves = (tabId: string): string[] => {
      const root = store.getState().terminalLayoutsByTabId[tabId]?.root
      return root ? leaves(root) : []
    }

    sendTree(tab2.id)
    await new Promise((resolve) => setTimeout(resolve, 0))
    for (let step = 0; step < STEPS; step += 1) {
      // One to three frames or window-local changes coalesce into each flush.
      for (let change = 1 + Math.floor(rnd() * 3); change > 0; change -= 1) {
        const tabId = pick([tab1.id, tab2.id])
        const tree = trees.get(tabId)!
        const ids = leaves(tree.root)
        const op = pick([
          'split',
          'split',
          'close',
          'move',
          'ratio',
          'bind',
          'title',
          'chat',
          'focus',
          'focus',
          'scrollback',
          'rowPty'
        ])
        if (op === 'split' && ids.length < 5) {
          const target = pick(ids)
          const added = leafId(++nextLeaf)
          const direction = pick(['vertical', 'horizontal'] as const)
          tree.root = mapLeaves(tree.root, (id) =>
            id === target
              ? { type: 'split', direction, ratio: 0.5, first: leaf(id), second: leaf(added) }
              : leaf(id)
          )
          tree.panes.set(added, {
            leafId: added,
            ...(rnd() < 0.3 ? { ptyId: `pty-${++nextPty}` } : {})
          })
          sendTree(tabId)
        } else if (op === 'close' && ids.length > 1) {
          const target = pick(ids)
          const bound = tree.panes.get(target)!.ptyId
          tree.root = withoutLeaf(tree.root, target)!
          tree.panes.delete(target)
          if (tree.chatLeafId === target) {
            delete tree.chatLeafId
          }
          emit({
            paneTrees: { set: [treeOf(tabId)] },
            ...(bound && rnd() < 0.7 ? { bindings: { removed: [target] } } : {})
          })
        } else if (op === 'move' && ids.length > 1) {
          const a = pick(ids)
          const b = pick(ids.filter((id) => id !== a))
          tree.root = mapLeaves(tree.root, (id) => leaf(id === a ? b : id === b ? a : id))
          sendTree(tabId)
        } else if (op === 'ratio') {
          const reratio = (node: Node): Node =>
            node.type === 'leaf'
              ? node
              : {
                  ...node,
                  ratio: Math.round(rnd() * 10) / 10 || 0.5,
                  first: reratio(node.first),
                  second: reratio(node.second)
                }
          tree.root = reratio(tree.root)
          sendTree(tabId)
        } else if (op === 'bind') {
          const target = pick(ids)
          const pane = tree.panes.get(target)!
          if (pane.ptyId && rnd() < 0.4) {
            delete pane.ptyId
            emit({ bindings: { removed: [target] } })
          } else {
            pane.ptyId = `pty-${++nextPty}`
            emit({ bindings: { set: [{ leafId: target, ptyId: pane.ptyId }] } })
          }
        } else if (op === 'title') {
          const pane = tree.panes.get(pick(ids))!
          const roll = rnd()
          if (roll < 0.3) {
            pane.title = pick(['Build', 'Terminal 1', 'Terminal 2'])
          } else if (roll < 0.5) {
            delete pane.title
          } else if (roll < 0.8) {
            pane.liveTitle = pick(['vim', 'zsh', 'node'])
          } else {
            delete pane.liveTitle
          }
          sendTree(tabId)
        } else if (op === 'chat') {
          tree.chatLeafId = rnd() < 0.5 ? pick(ids) : undefined
          sendTree(tabId)
        } else if (op === 'focus') {
          const current = store.getState().terminalLayoutsByTabId[tabId]
          const shown = shownLeaves(tabId)
          if (current && shown.length > 0) {
            store.getState().setTabLayout(tabId, {
              ...current,
              activeLeafId: pick(shown),
              expandedLeafId: rnd() < 0.3 ? pick(shown) : null
            })
          }
        } else if (op === 'scrollback') {
          const shown = shownLeaves(tabId).filter(() => rnd() < 0.5)
          if (shown.length > 0) {
            store
              .getState()
              .setTabLocalOnlyScrollback(tabId, Object.fromEntries(shown.map((id) => [id, 'x'])))
          }
        } else if (op === 'rowPty') {
          const bound = ids.flatMap((id) => tree.panes.get(id)!.ptyId ?? [])
          if (bound.length > 0) {
            store.getState().updateTabPtyId(tabId, pick(bound))
          }
        }
      }
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(errors, `seed ${seed} step ${step}`).toEqual([])
    }
  })
})
