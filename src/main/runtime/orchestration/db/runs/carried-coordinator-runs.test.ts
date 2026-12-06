import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../orchestration-db'
import { formatOrcaSessionAddress } from '../../../../../shared/agent-session/identity/orca-session-address'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { carryCoordinatorChatRuns } from './retired-coordinator-runs'

const OLD_CHAT = testOrcaSessionId('7d3c1e52-9a4b-4f0e-8c21-5b6a7f8e9d01')
const NEW_CHAT = testOrcaSessionId('1f2e3d4c-5b6a-4978-8a9b-0c1d2e3f4a5b')
const key = (orcaSessionId: string) => ({
  orcaSessionId: testOrcaSessionId(orcaSessionId),
  paneKey: null,
  terminalHandle: null
})

// A bot's `/new` replaces its Chat while a worker it started still runs: the report must reach the new Chat.
describe("a replaced bot Chat's Runs", () => {
  let db: OrchestrationDb

  beforeEach(() => {
    db = new OrchestrationDb(':memory:')
  })
  afterEach(() => {
    db.close()
  })

  function runOnOldChat(objective: string): string {
    return db.createRun({
      objective,
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: OLD_CHAT
    }).id
  }

  it('follow the new Chat while they have work out, and the settled ones retire', () => {
    const working = runOnOldChat('working')
    db.createTask({ id: 'task_working00001', spec: 'still running', runId: working })
    const settled = runOnOldChat('settled')
    db.createTask({ id: 'task_settled00001', spec: 'done', runId: settled })
    db.db.prepare("UPDATE tasks SET status = 'completed' WHERE id = 'task_settled00001'").run()
    // A worker's report the old Chat never read.
    db.insertMessage({
      from: 'term_worker',
      to: formatOrcaSessionAddress(OLD_CHAT),
      subject: 'done',
      body: 'report',
      type: 'worker_done',
      runId: working
    })

    expect(carryCoordinatorChatRuns(db, OLD_CHAT, NEW_CHAT)).toEqual([working])

    expect(db.runsBoundToCoordinator(key(OLD_CHAT))).toEqual([])
    expect(db.runsBoundToCoordinator(key(NEW_CHAT)).map((run) => run.id)).toEqual([working])
    expect(db.getRun(settled)).toMatchObject({ coordinator_orca_session_id: null })
    expect(
      db.db.prepare("SELECT to_handle FROM messages WHERE type = 'worker_done'").get()
    ).toEqual({ to_handle: `run:${working}` })
  })

  it('carry a Run whose only open work is a worker a paired server runs', () => {
    const run = runOnOldChat('remote follow-up')
    db.createTask({ id: 'task_remote000001', spec: 'first attempt', runId: run })
    db.db.prepare("UPDATE tasks SET status = 'completed' WHERE id = 'task_remote000001'").run()
    // Its follow-up runs on the server; this Orca knows it only by its record.
    db.db
      .prepare(
        `INSERT INTO remote_dispatches (dispatch_id, conversation_id, run_id, environment_id, task_id, status)
         VALUES ('ctx_followup0001', 'peerconv_1', ?, 'env_server', 'task_serveronly1', 'dispatched')`
      )
      .run(run)

    expect(carryCoordinatorChatRuns(db, OLD_CHAT, NEW_CHAT)).toEqual([run])
    expect(db.getCurrentRunForCoordinator(key(NEW_CHAT))?.id).toBe(run)
  })

  it('hand the new Chat a report the old one was pointed at but never read, and redrive its bind', () => {
    const run = runOnOldChat('pointed report')
    db.createTask({ id: 'task_pointed00001', spec: 'still running', runId: run })
    const pointed = db.insertMessage({
      runId: run,
      from: 'term_worker',
      to: `run:${run}`,
      subject: 'done',
      type: 'worker_done'
    })
    db.db.prepare("UPDATE messages SET delivered_at = datetime('now') WHERE id = ?").run(pointed.id)
    const bound = vi.fn()
    db.runCoordinatorBoundListener = bound

    expect(carryCoordinatorChatRuns(db, OLD_CHAT, NEW_CHAT)).toEqual([run])

    expect(db.getMessageById(pointed.id)).toMatchObject({ read: 0, delivered_at: null })
    expect(bound).toHaveBeenCalledWith(run)
  })
})
