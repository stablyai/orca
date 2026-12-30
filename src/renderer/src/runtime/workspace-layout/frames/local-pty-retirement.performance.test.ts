// PR #69736: a pane update used to inventory a whole workspace and visit every coalesced row.
import { expect, it } from 'vitest'
import { frameRetiredLocalRowBindingsPatch } from './workspace-layout-frame-builds'
import {
  seed,
  terminalRow,
  countReads,
  hold
} from './local-pty-retirement-performance.test-fixture'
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
// PR #69736: a second held leaf used to scan its history after the shared list shrank.
it.each([20, 200])('bounds shared attachment shrink with %i predecessors per held leaf', (n) => {
  const { flush, tracker, state, tabs } = seed(1, 2)
  const release = hold('tab-0')
  const panes = tabs[0]!.terminal.panes
  const binding = (leafId: string, i: number) => ({
    leafId,
    ptyId: `prior-${leafId}-${i}`,
    ptyGeneration: i + 2
  })
  const series = (leafId: string) => Array.from({ length: n + 1 }, (_, i) => binding(leafId, i))
  const history = panes.flatMap(({ leafId }) => series(leafId))
  state.ptyIdsByTabId['tab-0'] = history.map(({ ptyId }) => ptyId)
  flush({ bindings: { set: history } })
  let reads = 0
  state.ptyIdsByTabId['tab-0'] = countReads(['prior-tab-0-1-0'], () => reads++)
  const set = panes.map(({ leafId }) => binding(leafId, n + 1))
  expect(flush({ bindings: { set } }).retired).toBeUndefined()
  release()
  tracker.released('hot')
  const ids = flush({}).retired?.get('hot')?.get('tab-0')?.ids
  expect(ids).toEqual(['old-0-0', 'old-0-1', 'prior-tab-0-1-0'])
  expect(reads).toBe(1)
})
