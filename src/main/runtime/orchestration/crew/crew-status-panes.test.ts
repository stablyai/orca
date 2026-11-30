import { expect, it } from 'vitest'
import type { CrewReadDependencies } from './crew-read-dependencies'
import { crewOnBusyHost } from './crew-status-panes.test-fixture'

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
