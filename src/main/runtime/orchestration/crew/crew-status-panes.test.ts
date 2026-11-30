import { expect, it } from 'vitest'
import type { CrewReadDependencies } from './crew-read-dependencies'
import { crewOnBusyHost } from './crew-status-panes.test-fixture'
import { CrewRelevance, scopedCrewChange } from './crew-changes'
import { CrewStatusPanes } from './crew-status-panes'

it('held statuses patched pane by pane equal a full projection, skipped panes included', async () => {
  const crew = crewOnBusyHost(200)
  try {
    for (let index = 0; index < 5; index++) {
      await crew.round(index)
    }
    // Worker 0 and worker 3's broken-out pane keep waiting; their clocks move with no notice. Only worker 7 then changes.
    crew.refreshSilently(crew.workers[0], 50_000)
    crew.refreshSilently(crew.brokenOut, 50_000)
    // A pane no crew shows renews its clock too: noted, read on the next status read, waking nothing.
    const reads = crew.projected.length
    crew.refreshClock(crew.unshownPane, 50_000)
    await Promise.resolve()
    expect(crew.projected.length).toBe(reads)
    await crew.observeWorker(7, 'done')
    // In order too: equal delivery times keep the first, so order picks the shown evidence.
    expect(crew.held()).toEqual(crew.fullProjection())
  } finally {
    crew.stop()
  }
})

const evidence = (paneKey: string) =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: patching reads only the pane and binding.
  ({
    activity: { paneKey },
    binding: { kind: 'unresolved' }
  }) as unknown as CrewReadDependencies['statuses'][number]

/** A host whose hook rows are `rows`; `fullReads` counts reads of every pane. */
function hostRows(rows: string[]) {
  const host = { rows, fullReads: 0 }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these reads use only statuses and statusesOfPanes.
  const deps = {
    get statuses() {
      host.fullReads++
      return host.rows.map(evidence)
    },
    statusesOfPanes: (panes: ReadonlySet<string>) =>
      host.rows.filter((pane) => panes.has(pane)).map(evidence)
  } as unknown as CrewReadDependencies
  return { host, deps }
}

const panesOf = (statuses: CrewReadDependencies['statuses']) =>
  statuses.map((status) => status.activity.paneKey)

it('each kind of change reaches the next read, patched or full', () => {
  const { host, deps } = hostRows(['a', 'b'])
  const shown = new CrewRelevance()
  shown.sessions.add('shown-chat')
  const panes = new CrewStatusPanes()
  const note = (paneKeys: string[]) =>
    panes.note(scopedCrewChange(['status'], { paneKeys: new Set(paneKeys) }))
  let held = { statuses: panes.current({ statuses: [] }, deps, shown, 0).statuses }
  const read = (now: number) => {
    const result = panes.current(held, deps, shown, now)
    held = { statuses: result.statuses }
    return result
  }
  // A pane added after the first read is appended; a removed one is dropped.
  host.rows = ['a', 'b', 'c']
  note(['c'])
  expect([read(1).full, panesOf(held.statuses)]).toEqual([false, ['a', 'b', 'c']])
  host.rows = ['a', 'c']
  note(['b'])
  expect([read(2).full, panesOf(held.statuses)]).toEqual([false, ['a', 'c']])
  // A chat no crew shows reads only noted panes; a shown chat reads every pane.
  panes.note(scopedCrewChange(['status'], { sessionIds: new Set(['other-chat']) }))
  expect(read(3).full).toBe(false)
  panes.note(scopedCrewChange(['status'], { sessionIds: new Set(['shown-chat']) }))
  expect(read(4).full).toBe(true)
  // A change naming no pane, or more than 256 panes, reads every pane.
  panes.note(new Set(['status']))
  expect(read(5).full).toBe(true)
  note(Array.from({ length: 257 }, (_, index) => `p${index}`))
  expect(read(6).full).toBe(true)
  expect(host.fullReads).toBe(4)
})

it('a rebuild from patched statuses does not postpone the minute full read', () => {
  const { host, deps } = hostRows(['a', 'b'])
  const shown = new CrewRelevance()
  const panes = new CrewStatusPanes()
  const changed = () => panes.note(scopedCrewChange(['status'], { paneKeys: new Set(['a']) }))
  const held = { statuses: [evidence('a'), evidence('b')] }
  expect(panes.current(held, deps, shown, 0).full).toBe(true)
  changed()
  expect(panes.current(held, deps, shown, 30_000).full).toBe(false)
  // That read's bindings moved, so the host rebuilt from the patched statuses.
  panes.clear(false, 30_000)
  changed()
  expect(panes.current(held, deps, shown, 61_000).full).toBe(true)
  expect(host.fullReads).toBe(2)
})
