// PR #69736: a pane update used to inventory a whole workspace and visit every coalesced row.
import {
  createLocalPaneObservations,
  noteLocalRecord,
  type LocalWorkspace
} from './frame-local-pane-observations'
import { expect, it, onTestFinished, vi } from 'vitest'
import { frameRetiredLocalRowBindingsPatch } from './workspace-layout-frame-builds'
import {
  seed,
  terminalRow,
  measureRetirement,
  countReads,
  countHistory,
  counted,
  hold
} from './local-pty-retirement-performance.test-fixture'
import { LEAF_A, TAB_ID, setupLocal } from './local-pty-retirement.test-fixture'
it('publishes local replacement and retirement in one store write', async () => {
  const { store, init, bind } = setupLocal([{ leafId: LEAF_A, ptyId: 'old', ptyGeneration: 1 }])
  await init()
  store.getState().updateTabPtyId(TAB_ID, 'old')
  const writes: unknown[] = []
  const unsubscribe = store.subscribe(({ terminalLayoutsByTabId, ptyIdsByTabId }) => {
    writes.push([terminalLayoutsByTabId[TAB_ID]?.ptyIdsByLeafId?.[LEAF_A], ptyIdsByTabId[TAB_ID]])
  })
  onTestFinished(unsubscribe)
  await bind(2, [{ leafId: LEAF_A, ptyId: 'new', ptyGeneration: 2 }])
  expect(writes).toEqual([['new', []]])
})
const replacement = { leafId: 'tab-0-0', ptyId: 'new', ptyGeneration: 2 }
it.each([750, 7500])('bounds release candidates after %i held flushes', (count) => {
  const { tracker, flush } = seed(1, 1)
  const release = hold('tab-0')
  for (let i = 0; i < count; i++) {
    const next = { ...replacement, ptyId: String(i), ptyGeneration: i + 2 }
    flush({ bindings: { set: [next] } })
  }
  release()
  tracker.released('hot')
  expect(flush({}).retired?.get('hot')?.get('tab-0')?.ids.length).toBe(1)
})
it('checks one changed leaf and skips title, editor, status and repeated bindings', () => {
  for (const width of [20, 200]) {
    for (const depth of [2, 20]) {
      const { flush, tabs } = seed(width, depth)
      const { root, panes } = tabs[0]!.terminal
      const titles = panes.map(({ leafId }) => ({ leafId, liveTitle: 'busy' }))
      const tree = { tabId: 'tab-0', root: structuredClone(root), panes: titles }
      expect(flush({ paneTrees: { set: [tree] } }).visits).toBe(0)
      expect(flush({ editorDrafts: { removed: ['a'] } }).visits).toBe(0)
      const starting = { leafId: replacement.leafId, status: 'starting' as const }
      expect(flush({ bindings: { set: [starting] } }).visits).toBe(0)
      const { visits, retired } = flush({ bindings: { set: [replacement] } })
      expect(visits).toBe(1)
      expect(retired?.get('hot')?.get('tab-0')?.ids).toEqual(['old-0-0'])
      expect(flush({ bindings: { set: [replacement] } }).visits).toBe(0)
    }
  }
})
it('targets one retired tab and leaves adopted bindings untouched', () => {
  for (const width of [20, 200]) {
    const { flush, tabs } = seed(width, 2)
    const { retired } = flush({ bindings: { set: [replacement] } })
    let unrelated = 0
    const read = () => unrelated++
    const rows = tabs.map(({ id }, i) => {
      const row = terminalRow(id, 'hot', i, 'new')
      return i
        ? Object.defineProperties(row, { id: counted(id, read), ptyId: counted('new', read) })
        : row
    })
    const buckets: Record<string, typeof rows> = { hot: rows }
    for (const tab of tabs) {
      Object.defineProperty(buckets, tab.id, counted(rows, read))
    }
    const ptyIdsByTabId = { 'tab-0': ['old-0-0', 'new'] }
    const state = { tabsByWorktree: buckets, ptyIdsByTabId, terminalLayoutsByTabId: {} }
    const patch = frameRetiredLocalRowBindingsPatch(state, retired!)
    expect(patch.ptyIdsByTabId?.['tab-0']).toEqual(['new'])
    expect(patch.tabsByWorktree).toBeUndefined()
    const adopted = { ...state, ...patch }
    Object.defineProperty(adopted.ptyIdsByTabId, 'other', counted([], read))
    expect(frameRetiredLocalRowBindingsPatch(adopted, retired!)).toEqual({})
    expect(unrelated).toBe(0)
  }
})
it('skips pane binding reads on aligned already-absent candidates at 20 and 200 panes', () => {
  for (const n of [20, 200]) {
    const attached = Array.from({ length: n }, (_, i) => `live-${i}`)
    const result = measureRetirement('live-0', attached, ['old'], attached)
    expect(result.patch).toEqual({})
    expect(result.reads.list).toBeLessThanOrEqual(n)
    expect(result.reads).toMatchObject({ bindingMap: 0, bindings: 0, copies: 0 })
  }
})
it('skips attached-list scans when an aligned sibling-bound row qualifies and bounds multi-candidate lookups to O(K)', () => {
  for (const n of [20, 200]) {
    const prefix = Array.from({ length: n - 1 }, (_, i) => `live-${i}`)
    const attached = [...prefix, 'old']
    const single = measureRetirement('old', attached, ['old'], attached)
    expect(single.patch).toEqual({})
    expect(single.reads).toEqual({ list: 0, candidates: 1, bindingMap: 1, bindings: n, copies: 0 })
    const candidates = [...prefix.map((id) => `old-${id}`), 'old']
    const bound = measureRetirement('old', attached, candidates, candidates)
    expect(bound.patch).toEqual({})
    expect(bound.reads.list).toBe(0)
    expect(bound.reads.candidates).toBeLessThanOrEqual(2 * n)
    const retired = measureRetirement('live-0', attached, candidates, prefix)
    expect(retired.patch).toEqual({ ptyIdsByTabId: { 'tab-0': prefix } })
    expect(retired.reads.list).toBeLessThanOrEqual(2 * n - 1)
    expect(retired.reads.candidates).toBeLessThanOrEqual(2 * n)
  }
})
it('filters aligned tail retirements in a single prefix pass below 2N reads at 20 and 200 IDs', () => {
  for (const n of [20, 200]) {
    const live = Array.from({ length: n }, (_, i) => `live-${i}`)
    const prefix = live.slice(0, -1)
    const result = measureRetirement('live-0', [...prefix, 'old'], ['old'], live)
    expect(result.patch.ptyIdsByTabId?.['tab-0']).toEqual(prefix)
    expect(result.patch.tabsByWorktree).toBeUndefined()
    expect(result.reads.list).toBeLessThanOrEqual(2 * n - 1)
    expect(result.reads.copies).toBe(1)
  }
})
it.each([20, 200])('skips %i unrelated workspaces for a displaced absent PTY', (n) => {
  const { flush, tabs } = seed(20, 2)
  const { retired } = flush({ bindings: { set: [replacement] } })
  const rows = tabs.map(({ id }, i) => terminalRow(id, 'hot', i, 'new')).toReversed()
  let bucketReads = 0
  let rowReads = 0
  const buckets: Record<string, typeof rows> = { hot: rows }
  for (let i = 0; i < n; i++) {
    const key = `unrelated-${i}`
    const row = terminalRow(key, key, 0, key)
    const id = counted(key, () => rowReads++)
    const bucket = counted([row], () => bucketReads++)
    Object.defineProperty(row, 'id', id)
    Object.defineProperty(buckets, key, bucket)
  }
  const ptyIdsByTabId = { 'tab-0': ['new'] }
  const state = { tabsByWorktree: buckets, ptyIdsByTabId, terminalLayoutsByTabId: {} }
  const patch = frameRetiredLocalRowBindingsPatch(state, retired!)
  expect(patch).toEqual({})
  expect({ bucketReads, rowReads }).toEqual({ bucketReads: 0, rowReads: 0 })
})
it.each([20, 200])('bounds row reads for %i displaced coalesced candidates', (width) => {
  const { flush, tabs } = seed(width, 2)
  const set = tabs.map(({ id }) => ({ ...replacement, leafId: `${id}-0`, ptyId: `new-${id}` }))
  const { retired } = flush({ bindings: { set } })
  const oldId = (i: number) => `old-${i}-0`
  const rows = tabs
    .map(({ id }, i) => terminalRow(id, 'hot', i, i % 2 === 0 ? oldId(i) : `new-${id}`))
    .toReversed()
  let rowReads = 0
  const countedRows = countReads(rows, () => rowReads++)
  const ptyIdsByTabId = Object.fromEntries(tabs.map(({ id }, i) => [id, [oldId(i), `new-${id}`]]))
  const empty = { root: null, activeLeafId: null, expandedLeafId: null }
  const terminalLayoutsByTabId = Object.fromEntries(
    tabs
      .filter((_, i) => i % 2 === 0)
      .map(({ id }, i) => [id, { ...empty, ptyIdsByLeafId: { [`${id}-1`]: oldId(2 * i) } }])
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
it.each([20, 200])('bounds held pruning reads at %i rows and attached IDs', (n) => {
  for (const sparse of [false, true]) {
    const { flush, tabs, state, tracker } = seed(n, 1)
    const releases = tabs.map(({ id }) => hold(id))
    let rowReads = 0
    let listReads = 0
    const rows = tabs.map(({ id }, i) => {
      const row = terminalRow(id, 'hot', i, 'old-0-0')
      const counter = counted(id, () => rowReads++)
      return Object.defineProperty(row, 'id', counter)
    })
    Object.assign(state.tabsByWorktree, {
      hot: sparse ? [rows[1]!, rows[0]!, ...rows.slice(2)] : rows.toReversed()
    })
    const ids = Array.from({ length: n }, (_, i) => `prior-${i}`)
    const predecessors = sparse ? ids.slice(0, 2) : ids
    state.ptyIdsByTabId[sparse ? 'tab-1' : 'tab-0'] = countReads(ids, () => listReads++)
    const set = (sparse ? tabs.slice(1, 2) : tabs).flatMap(({ id }, i) =>
      (i === 0 ? [...predecessors, 'new'] : ['prior', 'new']).map((ptyId, j) => ({
        leafId: `${id}-0`,
        ptyId,
        ptyGeneration: j + 2
      }))
    )
    using survivorHas = vi.spyOn(Map.prototype, 'has')
    flush({ bindings: { set } })
    expect(survivorHas.mock.calls.filter(([id]) => String(id).startsWith('prior-'))).toHaveLength(0)
    expect.soft(rowReads, 'held row ID reads').toBeLessThanOrEqual(sparse ? 2 : 2 * n)
    expect.soft(listReads, 'held attachment reads').toBeLessThanOrEqual(sparse ? 2 : n)
    if (!sparse) {
      listReads = 0
      state.ptyIdsByTabId['tab-0'] = countReads(['prior-0'], () => listReads++)
      flush({ bindings: { set: [{ ...replacement, ptyId: 'latest', ptyGeneration: n + 3 }] } })
      expect(listReads).toBe(1)
      releases[0]!()
      tracker.released('hot')
      expect(flush({}).retired?.get('hot')?.get('tab-0')?.ids).toEqual(['old-0-0', 'prior-0'])
    }
    releases.forEach((end) => end())
  }
})
it('drops closed held tabs and defers the surviving tab until release without another frame', () => {
  for (const width of [20, 200]) {
    const { tracker, layout, tabs, cache, holds, state } = seed(width * 2, 1)
    const release = tabs.map(({ id }) => hold(id))
    layout.tabs = tabs.slice(0, width)
    layout.tabs[0]!.terminal!.panes = [replacement]
    tracker.noteFrame({ type: 'workspace', key: 'hot', layout })
    expect(tracker.observe(cache, ['hot'], holds, state)).toBeUndefined()
    release.slice(width).forEach((end) => end())
    expect(tracker.leafCount('hot')).toBe(width)
    release[0]!()
    tracker.released('hot')
    const retired = tracker.observe(cache, ['hot'], holds, state)
    expect(retired?.get('hot')?.get('tab-0')?.ids).toEqual(['old-0-0'])
    expect(tracker.leafCount('hot')).toBe(width)
  }
})
it.each([20, 200])('shares one attachment scan across %i held leaves on reconnect', (n) => {
  const { tracker, layout, cache, holds, state, flush } = seed(1, n)
  hold('tab-0')
  const terminal = layout.tabs[0]!.terminal!
  const set = terminal.panes.map(({ leafId }, i) => ({ ...replacement, leafId, ptyId: String(i) }))
  let reads = 0
  const ids = set.map(({ ptyId }) => ptyId)
  state.ptyIdsByTabId['tab-0'] = countReads(ids, () => reads++)
  flush({ bindings: { set } })
  terminal.panes = set.map(({ leafId }) => ({ leafId, ptyId: `new-${leafId}`, ptyGeneration: 3 }))
  tracker.noteFrame({ type: 'snapshot', epoch: 'a', seq: 3, workspaces: [{ key: 'hot', layout }] })
  tracker.observe(cache, ['hot'], holds, state)
  expect(reads).toBe(n)
})
it.each([20, 200])('visits %i deferred entries once per release burst', (n) => {
  const { cache, holds, state, tabs } = seed(n, 1)
  const observed = new Map<string, LocalWorkspace>()
  const tracker = createLocalPaneObservations(observed)
  const releases = tabs.map(({ id }) => hold(id))
  tracker.observe(cache, ['hot'], holds, state)
  const { deferred } = observed.get('hot')!
  let visits = 0
  deferred[Symbol.iterator] = () => {
    visits += deferred.size
    return deferred.entries()
  }
  for (const release of releases) {
    release()
    tracker.released('hot')
  }
  tracker.observe(cache, ['hot'], holds, state)
  expect(visits).toBe(n)
})
// PR #69736: a second held leaf used to scan its history after the shared list shrank.
it.each([20, 200])('bounds shared attachment shrink with %i predecessors per held leaf', (n) => {
  const { cache, holds, state, tabs } = seed(1, 2)
  const observed = new Map<string, LocalWorkspace>()
  const tracker = createLocalPaneObservations(observed)
  const observe = () => tracker.observe(cache, ['hot'], holds, state)
  observe()
  const release = hold('tab-0')
  const ws = observed.get('hot')!
  const panes = tabs[0]!.terminal.panes
  const binding = (leafId: string, i: number) => ({
    leafId,
    ptyId: `prior-${leafId}-${i}`,
    ptyGeneration: i + 2
  })
  const series = (leafId: string) => Array.from({ length: n + 1 }, (_, i) => binding(leafId, i))
  const history = panes.flatMap(({ leafId }) => series(leafId))
  state.ptyIdsByTabId['tab-0'] = history.map(({ ptyId }) => ptyId)
  noteLocalRecord(ws, { key: 'hot', change: 'records', bindings: { set: history } })
  observe()
  const counts = countHistory(ws, n)
  state.ptyIdsByTabId['tab-0'] = countReads(['prior-tab-0-1-0'], () => counts.reads++)
  const latest = panes.map(({ leafId }) => binding(leafId, n + 1))
  noteLocalRecord(ws, { key: 'hot', change: 'records', bindings: { set: latest } })
  expect(observe()).toBeUndefined()
  release()
  tracker.released('hot')
  const ids = observe()?.get('hot')?.get('tab-0')?.ids
  expect(ids).toEqual(['old-0-0', 'old-0-1', 'prior-tab-0-1-0'])
  expect(counts).toEqual({ reads: 1, visits: 0, deletes: 0 })
})
