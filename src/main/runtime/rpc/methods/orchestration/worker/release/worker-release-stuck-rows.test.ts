import { afterEach, describe, expect, it, vi } from 'vitest'
import '../../../../../orchestration/db/contract-constants'
import '../../../../../orchestration/db/messages/mailbox-routing-page'
import '../../../../../orchestration/db/dispatch-row-writer'
import '../../../../../orchestration/db/attempt-outcome-projection'
import {
  createWorkerReleaseFixture,
  deferred,
  type WorkerReleaseFixture
} from './worker-release.test-fixture'

// The server facts `orca orchestration worker-release-stuck` builds on: what a stuck row looks like on
// the wire, and what two releases of the same stuck row do.
describe('stuck (release_unknown) worker rows', () => {
  let fixture: WorkerReleaseFixture | undefined

  afterEach(() => {
    fixture?.db.close()
    fixture = undefined
    vi.restoreAllMocks()
  })

  async function stuckWorker(state: 'succeeded' | 'stopped') {
    fixture = createWorkerReleaseFixture()
    const { db } = fixture
    const { dispatchId } = await fixture.startSettledWorker()
    if (state === 'stopped') {
      db.db
        .prepare("UPDATE worker_dispatches SET state = 'stopped' WHERE dispatch_id = ?")
        .run(dispatchId)
    }
    db.db
      .prepare(
        "UPDATE worker_terminal_resources SET release_state = 'unknown' WHERE owner_dispatch_id = ?"
      )
      .run(dispatchId)
    fixture.goneAfterSettle()
    return { db, dispatchId }
  }

  it('carries the host only in the projection, never the stored host scope', async () => {
    const { db, dispatchId } = await stuckWorker('succeeded')
    const scopes: [string | null, { kind: string; id: string }][] = [
      [null, { kind: 'local', id: 'local' }],
      ['{"kind":"local","hostId":"local"}', { kind: 'local', id: 'local' }],
      ['{"kind":"wsl","hostId":"local","distro":"Ubuntu"}', { kind: 'local', id: 'local' }],
      ['{"kind":"ssh","targetId":"build-box"}', { kind: 'remote', id: 'build-box' }],
      ['not json', { kind: 'remote', id: 'unknown' }]
    ]
    for (const [scope, host] of scopes) {
      db.db
        .prepare('UPDATE worker_terminal_resources SET host_scope = ? WHERE owner_dispatch_id = ?')
        .run(scope, dispatchId)
      const listed = (await fixture!.call('orchestration.workerList', {
        paginate: true,
        terminalState: 'release_unknown',
        limit: 100
      })) as {
        workers: { terminalState: string; resource: object; projection: { host: unknown } }[]
      }
      expect(listed.workers).toHaveLength(1)
      expect(listed.workers[0].terminalState).toBe('release_unknown')
      expect(listed.workers[0].projection.host).toEqual(host)
      expect(listed.workers[0].resource).not.toHaveProperty('hostScope')
    }
  })

  for (const state of ['succeeded', 'stopped'] as const) {
    it(`settles a ${state} stuck row once when two releases race, losing nothing`, async () => {
      const { db, dispatchId } = await stuckWorker(state)
      const listing = deferred<{ processes: never[]; inProcessOwner: boolean }>()
      fixture!.loseWorkerTerminal(() => listing.promise)
      const notices = vi.spyOn(db.crewChanges, 'notify')

      const first = fixture!.call('orchestration.workerRelease', { dispatch: dispatchId })
      const second = fixture!.call('orchestration.workerRelease', { dispatch: dispatchId })
      listing.resolve({ processes: [], inProcessOwner: false })
      const states = (await Promise.all([first, second])).map(
        (receipt) => (receipt as { state: string }).state
      )

      expect(states.sort()).toEqual(['already_released', 'released'])
      expect(db.getWorkerTerminalResourceByOwner(dispatchId)?.release_state).toBe('released')
      const topology = notices.mock.calls.filter(([facets]) => facets?.has('topology'))
      expect(topology).toHaveLength(1)
    })
  }
})
