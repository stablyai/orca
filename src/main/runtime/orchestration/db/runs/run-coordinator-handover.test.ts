import { afterEach, describe, expect, it } from 'vitest'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { OrchestrationDb } from '../orchestration-db'
import { dispatchReportMailbox } from '../../workers/reports/dispatch-report-mailbox'
import { currentRunCoordinatorOrcaSessionId } from './run-coordinator-orca-session'
import { handOverCoordinatorChatRuns } from './run-coordinator-handover'

const CLOSED = testOrcaSessionId('7b0c4c55-1f7e-4c55-9d43-1b1a8c3c0a01')
const HOME = testOrcaSessionId('7b0c4c55-1f7e-4c55-9d43-1b1a8c3c0a02')
const party = (orcaSessionId: typeof HOME) => ({
  orcaSessionId,
  paneKey: null,
  terminalHandle: null
})

let db: OrchestrationDb
afterEach(() => db.close())

describe('handing a closed chat’s Runs over', () => {
  it('rejects a run-use based on the old generation without unbinding the caller’s own Run', () => {
    db = new OrchestrationDb(':memory:')
    const caller = { coordinatorHandle: 'term_next', coordinatorPaneKey: 'tab:next' }
    const own = db.runs.createRun({ objective: 'own work', ...caller })
    const room = db.runs.createRun({
      objective: 'room work',
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: CLOSED
    })

    const bind = (expectedConsumerGeneration: number) =>
      db.runBindings.bindRun({ runId: room.id, ...caller, expectedConsumerGeneration })

    handOverCoordinatorChatRuns(db, CLOSED, HOME)

    expect(() => bind(1)).toThrow(
      expect.objectContaining({
        code: 'consumer_fenced',
        data: expect.objectContaining({ effectsApplied: false })
      })
    )
    expect(currentRunCoordinatorOrcaSessionId(db.runs.getRun(room.id)!)).toBe(HOME)
    expect(db.runs.getRun(own.id)).toMatchObject({
      coordinator_handle: 'term_next',
      consumer_generation: 1
    })
    expect(bind(2)).toMatchObject({ coordinator_handle: 'term_next', consumer_generation: 3 })
  })

  it('sends its workers’ reports, already pointed or still to come, to the chat that reads now', () => {
    db = new OrchestrationDb(':memory:')
    const own = db.runs.createRun({
      objective: 'home work',
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: HOME
    })
    const room = db.runs.createRun({
      objective: 'room work',
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: CLOSED
    })
    const task = db.tasks.createTask({ runId: room.id, spec: 'work' })
    const dispatch = db.dispatches.createDispatchContext({
      taskId: task.id,
      assigneeHandle: 'term_worker',
      creator: { kind: 'system' },
      maxDepth: Number.MAX_SAFE_INTEGER
    })
    // A report the closed chat was pointed at but never read.
    const pointed = db.messages.insertMessage({
      runId: room.id,
      from: 'term_worker',
      to: dispatchReportMailbox(db, dispatch),
      subject: 'done',
      type: 'worker_done'
    })
    db.db.prepare("UPDATE messages SET delivered_at = datetime('now') WHERE id = ?").run(pointed.id)

    expect(handOverCoordinatorChatRuns(db, CLOSED, HOME)).toBe(true)

    expect(db.runs.runsBoundToCoordinator(party(CLOSED))).toEqual([])
    expect(
      db.runs
        .runsBoundToCoordinator(party(HOME))
        .map((run) => run.id)
        .toSorted()
    ).toEqual([own.id, room.id].toSorted())
    expect(currentRunCoordinatorOrcaSessionId(db.runs.getRun(room.id)!)).toBe(HOME)
    expect(dispatchReportMailbox(db, dispatch)).toBe(`run:${room.id}`)
    expect(db.inbox.getMessageById(pointed.id)).toMatchObject({ read: 0, delivered_at: null })
    expect(handOverCoordinatorChatRuns(db, CLOSED, HOME)).toBe(false)
  })
})
