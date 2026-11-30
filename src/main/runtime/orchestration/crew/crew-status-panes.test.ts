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

it('a rebuild from patched statuses does not postpone the minute full read', () => {
  const evidence = (paneKey: string) =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: patching reads only the pane and binding.
    ({
      activity: { paneKey },
      binding: { kind: 'unresolved' }
    }) as unknown as CrewReadDependencies['statuses'][number]
  let fullReads = 0
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these reads use only statuses and statusesOfPanes.
  const deps = {
    get statuses() {
      fullReads++
      return [evidence('a'), evidence('b')]
    },
    statusesOfPanes: (panes: ReadonlySet<string>) => [...panes].map(evidence)
  } as unknown as CrewReadDependencies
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
  expect(fullReads).toBe(2)
})
