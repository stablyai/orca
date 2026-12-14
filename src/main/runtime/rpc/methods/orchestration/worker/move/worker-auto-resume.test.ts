import { afterEach, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import { WorkerAutoResume, type WorkerAutoResumeDeps } from './worker-auto-resume'

let db: OrchestrationDb | undefined

afterEach(() => {
  db?.close()
  db = undefined
})

it('starts no second copy of a worker whose non-pool host only fell silent, and tells its Run', async () => {
  const d = (db = new OrchestrationDb(':memory:'))
  const run = d.createRun({ objective: 'x', coordinatorHandle: 'coord', coordinatorPaneKey: null })
  const task = d.createTask({ spec: 'x', runId: run.id })
  d.db
    .prepare(
      `INSERT INTO remote_dispatches (dispatch_id, conversation_id, run_id, environment_id, task_id, status, created_at)
       VALUES ('d-1', 'conv-1', ?, 'laptop', ?, 'dispatched', '2026-12-01 09:59:00')`
    )
    .run(run.id, task.id)
  const timers: (() => void)[] = []
  const candidates = vi.fn(async () => ['vm'])
  const host = {
    getOrchestrationDb: () => d,
    notifyMessageArrived: () => {},
    getFederationLeases: () => ({
      getDispatchLease: () => undefined,
      list: () => ({ servers: [{ environmentId: 'laptop', state: 'away' }], dispatches: [] }),
      resolve: () => false,
      subscribe: () => () => {}
    })
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the away path reads only these members.
  const runtime = host as unknown as WorkerAutoResumeDeps['runtime']
  const autoResume = new WorkerAutoResume({
    runtime,
    setTimer: (fire) => {
      timers.push(fire)
      return { cancel: () => {} }
    },
    candidates
  })

  autoResume.observe({
    kind: 'server_away',
    lease: { environmentId: 'laptop', awayReason: 'laptop_silent' },
    dispatchIds: ['d-1']
  })
  while (timers.length > 0) {
    timers.shift()!()
    await Promise.resolve()
  }

  expect(candidates).not.toHaveBeenCalled()
  expect(d.getMessageById('msg_away_not_replaced_d-1')?.to_handle).toBe(`run:${run.id}`)
})
