import { expect, it } from 'vitest'
import type { CrewReadDependencies } from './crew-read-dependencies'
import { crewOnBusyHost } from './crew-status-panes.test-fixture'
import { CrewRelevance, scopedCrewChange } from './crew-changes'
import { CrewStatusPanes } from './crew-status-panes'

const byPane = (statuses: CrewReadDependencies['statuses']) =>
  [...statuses].sort((a, b) => a.activity.paneKey.localeCompare(b.activity.paneKey))

it('held statuses patched pane by pane equal a full projection, skipped panes included', async () => {
  const crew = crewOnBusyHost(200)
  try {
    for (let index = 0; index < 5; index++) {
      await crew.round(index)
    }
    // Worker 0 waits on and its row's clock moves with no notice; only worker 7 then changes.
    crew.refreshSilently(0, 50_000)
    await crew.observeWorker(7, 'done')
    expect(byPane(crew.held())).toEqual(byPane(crew.fullProjection()))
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
