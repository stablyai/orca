// PR #69736: a pane update used to inventory a whole workspace and visit every coalesced row.
import { expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import type { PublishedWorkspaceLayout } from '../../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import type { WorkspaceLayoutRecordChanges } from '../../../../../shared/workspace-layout/published-layout/workspace-layout-records'
import type {
  TerminalPaneLayoutNode,
  TerminalTab
} from '../../../../../shared/workspace-layout/terminal-tab-types'
import { NO_HELD_TABS } from '@/store/workspace-layout/frames/workspace-layout-frame-held-tabs'
import { holdTabPaneTree, isTabPaneTreeHeld } from '../intents/layout-owner-pane-tree-holds'
import {
  createLocalPaneRetirementTracker,
  frameRetiredLocalRowBindingsPatch
} from './workspace-layout-frame-builds'

import { LEAF_A, TAB_ID, setupLocal } from './local-pty-retirement.test-fixture'

it('publishes local replacement and retirement in one store write', async () => {
  const { store, init, bind } = setupLocal([{ leafId: LEAF_A, ptyId: 'old', ptyGeneration: 1 }])
  await init()
  store.getState().updateTabPtyId(TAB_ID, 'old')
  let writes = 0
  const unsubscribe = store.subscribe(() => {
    writes++
  })
  try {
    await bind(2, [{ leafId: LEAF_A, ptyId: 'new', ptyGeneration: 2 }])
    expect(writes).toBe(1)
  } finally {
    unsubscribe()
  }
})

function seed(width: number, depth: number) {
  let visits = 0
  let paneReads = 0
  const tabs = Array.from({ length: width }, (_, i) => {
    const id = `tab-${i}`
    const panes = Array.from({ length: depth }, (_, j) => ({
      leafId: `${id}-${j}`,
      get ptyId() {
        paneReads++
        return `old-${i}-${j}`
      },
      ptyGeneration: 1
    }))
    const root = panes.slice(1).reduce<TerminalPaneLayoutNode>(
      (first, pane) => ({
        type: 'split',
        direction: 'vertical',
        first,
        second: { type: 'leaf', leafId: pane.leafId }
      }),
      { type: 'leaf', leafId: panes[0]!.leafId }
    )
    return {
      id,
      entityId: id,
      kind: 'terminal',
      createdAt: 1,
      customTitle: null,
      color: null,
      executionHostId: LOCAL_EXECUTION_HOST_ID,
      terminal: { root, panes }
    } satisfies PublishedWorkspaceLayout['tabs'][number]
  })
  const layout: PublishedWorkspaceLayout = {
    worktreeId: 'hot',
    groups: [],
    tabs,
    editorFiles: [],
    browserTabs: []
  }
  const tracker = createLocalPaneRetirementTracker()
  const holds = {
    held: NO_HELD_TABS,
    keepsTerminalLayout: (id: string) => {
      visits++
      return isTabPaneTreeHeld(id)
    }
  }
  const cache: Record<string, PublishedWorkspaceLayout> = { hot: layout }
  for (const { id } of tabs) {
    cache[id] = { ...layout, worktreeId: id, tabs: [] }
  }
  const keys = Object.keys(cache)
  tracker.noteFrame({
    type: 'snapshot',
    epoch: 'a',
    seq: 1,
    workspaces: keys.map((key) => ({ key, layout: cache[key]! }))
  })
  tracker.observe(cache, keys, holds)
  let seq = 1
  function flush(changes: WorkspaceLayoutRecordChanges) {
    visits = 0
    paneReads = 0
    tracker.noteFrame({
      type: 'records',
      epoch: 'a',
      seq: ++seq,
      workspaces: keys.map((key) => ({
        key,
        change: 'records',
        ...(key === 'hot' ? changes : { editorDrafts: { removed: ['a'] } })
      }))
    })
    const retired = tracker.observe(cache, keys, holds)
    expect(paneReads).toBe(0)
    return { visits, retired }
  }
  return { tracker, flush, layout, tabs, holds, cache }
}

const replacement = { leafId: 'tab-0-0', ptyId: 'new', ptyGeneration: 2 }

it('checks one changed leaf and skips title, editor, status and repeated bindings', () => {
  for (const [width, depth] of [
    [20, 2],
    [200, 2],
    [20, 20],
    [200, 20]
  ] as const) {
    const { flush, tabs } = seed(width, depth)
    const { root, panes } = tabs[0]!.terminal
    expect(
      flush({
        paneTrees: {
          set: [
            {
              tabId: 'tab-0',
              root: structuredClone(root),
              panes: panes.map(({ leafId }) => ({ leafId, liveTitle: 'busy' }))
            }
          ]
        }
      }).visits
    ).toBe(0)
    expect(flush({ editorDrafts: { removed: ['a'] } }).visits).toBe(0)
    expect(
      flush({ bindings: { set: [{ leafId: replacement.leafId, status: 'starting' }] } }).visits
    ).toBe(0)
    const changed = flush({ bindings: { set: [replacement] } })
    expect(changed.visits).toBe(1)
    expect(changed.retired?.get('hot')?.get('tab-0')?.ids).toEqual(['old-0-0'])
    expect(flush({ bindings: { set: [replacement] } }).visits).toBe(0)
  }
})

it('targets one retired tab and leaves adopted bindings untouched', () => {
  for (const width of [20, 200]) {
    const { flush, tabs } = seed(width, 2)
    const { retired } = flush({ bindings: { set: [replacement] } })
    let unrelated = 0
    const rows: TerminalTab[] = tabs.map(({ id }, i) => ({
      get id() {
        if (i !== 0) {
          unrelated++
        }
        return id
      },
      worktreeId: 'hot',
      title: id,
      createdAt: 1,
      sortOrder: i,
      color: null,
      customTitle: null,
      get ptyId() {
        if (i !== 0) {
          unrelated++
        }
        return 'new'
      }
    }))
    const buckets: Record<string, TerminalTab[]> = { hot: rows }
    for (const tab of tabs) {
      Object.defineProperty(buckets, tab.id, {
        get: () => {
          unrelated++
          return rows
        },
        enumerable: true
      })
    }
    const state = {
      tabsByWorktree: buckets,
      ptyIdsByTabId: { 'tab-0': ['old-0-0', 'new'] },
      terminalLayoutsByTabId: {}
    }
    const patch = frameRetiredLocalRowBindingsPatch(state, retired!)
    expect(patch.ptyIdsByTabId?.['tab-0']).toEqual(['new'])
    expect(patch.tabsByWorktree).toBeUndefined()
    const adopted = { ...state, ...patch }
    Object.defineProperty(adopted.ptyIdsByTabId, 'other', {
      enumerable: true,
      get() {
        unrelated++
        return []
      }
    })
    expect(frameRetiredLocalRowBindingsPatch(adopted, retired!)).toEqual({})
    expect(unrelated).toBe(0)
  }
})

function terminalRow(
  id: string,
  worktreeId: string,
  sortOrder: number,
  ptyId: string
): TerminalTab {
  return {
    id,
    worktreeId,
    title: id,
    createdAt: 1,
    sortOrder,
    color: null,
    customTitle: null,
    ptyId
  }
}

function measureAlignedRetirement(
  rowId: string,
  attached: string[],
  candidates: string[],
  live: string[]
) {
  const id = 'tab-0'
  const rows = [terminalRow(id, 'hot', 0, rowId)]
  const reads = { list: 0, copies: 0, candidates: 0, bindingMap: 0, bindings: 0 }
  const list = new Proxy(attached, {
    get(target, key, receiver) {
      if (typeof key === 'string' && /^\d+$/.test(key)) {
        reads.list++
      } else if (key === 'constructor') {
        reads.copies++
      }
      return Reflect.get(target, key, receiver)
    }
  })
  const ids = new Proxy(candidates, {
    get(target, key, receiver) {
      if (typeof key === 'string' && /^\d+$/.test(key)) {
        reads.candidates++
      }
      return Reflect.get(target, key, receiver)
    }
  })
  const bindings: Record<string, string> = {}
  for (const [i, ptyId] of live.entries()) {
    Object.defineProperty(bindings, i, {
      enumerable: true,
      get() {
        reads.bindings++
        return ptyId
      }
    })
  }
  const state = {
    tabsByWorktree: { hot: rows },
    ptyIdsByTabId: { [id]: list },
    terminalLayoutsByTabId: {
      [id]: {
        root: null,
        activeLeafId: null,
        expandedLeafId: null,
        get ptyIdsByLeafId() {
          reads.bindingMap++
          return bindings
        }
      }
    }
  }
  const retired = new Map([['hot', new Map([[id, { rowIndex: 0, ids }]])]])
  return { patch: frameRetiredLocalRowBindingsPatch(state, retired), reads }
}

it('skips pane binding reads on aligned already-absent candidates at 20 and 200 panes', () => {
  for (const n of [20, 200]) {
    const attached = Array.from({ length: n }, (_, i) => `live-${i}`)
    const result = measureAlignedRetirement('live-0', attached, ['old'], attached)
    expect(result.patch).toEqual({})
    expect(result.reads.list).toBeLessThanOrEqual(n)
    expect(result.reads).toMatchObject({ bindingMap: 0, bindings: 0, copies: 0 })
  }
})

it('skips attached-list scans when an aligned sibling-bound row qualifies and bounds multi-candidate lookups to O(K)', () => {
  for (const n of [20, 200]) {
    const prefix = Array.from({ length: n - 1 }, (_, i) => `live-${i}`)
    const attached = [...prefix, 'old']
    const single = measureAlignedRetirement('old', attached, ['old'], attached)
    expect(single.patch).toEqual({})
    expect(single.reads).toEqual({ list: 0, candidates: 1, bindingMap: 1, bindings: n, copies: 0 })

    const candidates = [...prefix.map((id) => `old-${id}`), 'old']
    const bound = measureAlignedRetirement('old', attached, candidates, candidates)
    expect(bound.patch).toEqual({})
    expect(bound.reads.list).toBe(0)
    expect(bound.reads.candidates).toBeLessThanOrEqual(2 * n)

    const retired = measureAlignedRetirement('live-0', attached, candidates, prefix)
    expect(retired.patch).toEqual({ ptyIdsByTabId: { 'tab-0': prefix } })
    expect(retired.reads.list).toBeLessThanOrEqual(2 * n - 1)
    expect(retired.reads.candidates).toBeLessThanOrEqual(2 * n)
  }
})

it('filters aligned tail retirements in a single prefix pass below 2N reads at 20 and 200 IDs', () => {
  for (const n of [20, 200]) {
    const live = Array.from({ length: n }, (_, i) => `live-${i}`)
    const prefix = live.slice(0, -1)
    const result = measureAlignedRetirement('live-0', [...prefix, 'old'], ['old'], live)
    expect(result.patch.ptyIdsByTabId?.['tab-0']).toEqual(prefix)
    expect(result.patch.tabsByWorktree).toBeUndefined()
    expect(result.reads.list).toBeLessThanOrEqual(2 * n - 1)
    expect(result.reads.copies).toBe(1)
  }
})

it.each([20, 200])(
  'leaves %i unrelated workspaces unread for a displaced already-absent PTY',
  (workspaceCount) => {
    const { flush, tabs } = seed(20, 2)
    const { retired } = flush({ bindings: { set: [replacement] } })
    const rows = tabs.map(({ id }, i) => terminalRow(id, 'hot', i, 'new')).toReversed()
    let bucketReads = 0
    let rowReads = 0
    const buckets: Record<string, TerminalTab[]> = { hot: rows }
    for (let i = 0; i < workspaceCount; i++) {
      const key = `unrelated-${i}`
      const row = {
        ...terminalRow(key, key, 0, key),
        get id() {
          rowReads++
          return key
        }
      }
      const bucket = [row]
      Object.defineProperty(buckets, key, {
        enumerable: true,
        get() {
          bucketReads++
          return bucket
        }
      })
    }
    const ids = ['new']
    const ptyIdsByTabId = { 'tab-0': ids }
    const state = { tabsByWorktree: buckets, ptyIdsByTabId, terminalLayoutsByTabId: {} }
    const patch = frameRetiredLocalRowBindingsPatch(state, retired!)
    expect(patch).toEqual({})
    const applied = { ...state, ...patch }
    expect(applied.tabsByWorktree).toBe(buckets)
    expect(applied.tabsByWorktree.hot).toBe(rows)
    expect(applied.ptyIdsByTabId).toBe(ptyIdsByTabId)
    expect(applied.ptyIdsByTabId['tab-0']).toBe(ids)
    expect({ bucketReads, rowReads }).toEqual({ bucketReads: 0, rowReads: 0 })
  }
)

it.each([20, 200])('bounds row reads for %i displaced coalesced candidates', (width) => {
  const { flush, tabs } = seed(width, 2)
  const { retired } = flush({
    bindings: {
      set: tabs.map(({ id }) => ({ leafId: `${id}-0`, ptyId: `new-${id}`, ptyGeneration: 2 }))
    }
  })
  const oldId = (i: number) => `old-${i}-0`
  const rows = tabs
    .map(({ id }, i) => terminalRow(id, 'hot', i, i % 2 === 0 ? oldId(i) : `new-${id}`))
    .toReversed()
  let rowReads = 0
  const countedRows = new Proxy(rows, {
    get(target, key, receiver) {
      if (typeof key === 'string' && /^\d+$/.test(key)) {
        rowReads++
      }
      return Reflect.get(target, key, receiver)
    }
  })
  const ptyIdsByTabId = Object.fromEntries(tabs.map(({ id }, i) => [id, [oldId(i), `new-${id}`]]))
  const terminalLayoutsByTabId = Object.fromEntries(
    tabs.flatMap(({ id }, i) =>
      i % 2 === 0
        ? [
            [
              id,
              {
                root: null,
                activeLeafId: null,
                expandedLeafId: null,
                ptyIdsByLeafId: { [`${id}-1`]: oldId(i) }
              }
            ]
          ]
        : []
    )
  )
  const patch = frameRetiredLocalRowBindingsPatch(
    { tabsByWorktree: { hot: countedRows }, ptyIdsByTabId, terminalLayoutsByTabId },
    retired!
  )
  expect(patch.tabsByWorktree).toBeUndefined()
  for (const [i, { id }] of tabs.entries()) {
    if (i % 2 === 0) {
      expect(patch.ptyIdsByTabId?.[id]).toBe(ptyIdsByTabId[id])
    } else {
      expect(patch.ptyIdsByTabId?.[id]).toEqual([`new-${id}`])
    }
  }
  // One hint per candidate, one bucket pass, and one fallback read per eligible candidate.
  expect(rowReads).toBeLessThanOrEqual(2 * width + width / 2)
})

it('drops closed held tabs and defers the surviving tab until release without another frame', () => {
  for (const width of [20, 200]) {
    const { tracker, layout, tabs, cache, holds } = seed(width * 2, 1)
    const release = tabs.map((tab) => holdTabPaneTree(tab.id))
    try {
      layout.tabs = tabs.slice(0, width)
      layout.tabs[0]!.terminal!.panes = [replacement]
      tracker.noteFrame({ type: 'workspace', key: 'hot', layout })
      expect(tracker.observe(cache, ['hot'], holds)).toBeUndefined()
      for (const end of release.slice(width)) {
        end()
      }
      expect(tracker.leafCount('hot')).toBe(width)
      release[0]!()
      tracker.released('hot')
      const retired = tracker.observe(cache, ['hot'], holds)
      expect(retired?.get('hot')?.get('tab-0')?.ids).toEqual(['old-0-0'])
      expect(tracker.leafCount('hot')).toBe(width)
    } finally {
      for (const end of release) {
        end()
      }
    }
  }
})
