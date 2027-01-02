import { afterEach, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import { WorkerAutoResume, type WorkerAutoResumeDeps } from './worker-auto-resume'

let db: OrchestrationDb | undefined

afterEach(() => {
  db?.close()
  db = undefined
})

it('starts no second copy of a worker whose paired host stays suspect, and tells its Run once per silence', async () => {
  const d = (db = new OrchestrationDb(':memory:'))
  const run = d.runs.createRun({
    objective: 'x',
    coordinatorHandle: 'coord',
    coordinatorPaneKey: null
  })
  const task = d.tasks.createTask({ spec: 'x', runId: run.id })
  d.db
    .prepare(
      `INSERT INTO remote_dispatches (dispatch_id, conversation_id, run_id, environment_id, task_id, status, created_at)
       VALUES ('d-1', 'conv-1', ?, 'vm', ?, 'dispatched', '2026-12-01 09:59:00')`
    )
    .run(run.id, task.id)
  const timers: (() => void)[] = []
  const candidates = vi.fn(async () => ['vm'])
  const host = {
    parts: {
      mail: { notifyMessageArrived: () => {} },
      orchestration: {
        getOrchestrationDb: () => d,
        getFederationLeases: () => ({
          getDispatchLease: () => undefined,
          list: () => ({ servers: [{ environmentId: 'vm', state: 'suspect' }], dispatches: [] }),
          resolve: () => false,
          subscribe: () => () => {}
        })
      }
    }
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

  const silence = (lastSeenAt: string) => {
    autoResume.observe({
      kind: 'server_suspect',
      lease: { environmentId: 'vm', awayReason: null, lastSeenAt },
      dispatchIds: ['d-1']
    })
    while (timers.length > 0) {
      timers.shift()!()
    }
  }
  silence('2026-12-01T10:00:00.000Z')
  silence('2026-12-01T10:00:00.000Z')
  silence('2026-12-01T11:00:00.000Z')

  expect(candidates).not.toHaveBeenCalled()
  const notices = d.db
    .prepare(
      `SELECT id, to_handle, body FROM messages WHERE id LIKE 'msg_away_not_replaced_%' ORDER BY id`
    )
    .all()
  expect(notices.map((row) => row.id)).toEqual([
    'msg_away_not_replaced_d-1_2026-12-01T10:00:00.000Z',
    'msg_away_not_replaced_d-1_2026-12-01T11:00:00.000Z'
  ])
  expect(notices[0]?.to_handle).toBe(`run:${run.id}`)
  expect(notices[0]?.body).toContain('orca orchestration server-lost --server vm')
})
