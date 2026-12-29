import { afterEach, describe, expect, it } from 'vitest'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { chatPaneKey } from '../../../../../shared/agent-session/view/structured-agent-session-projection'
import { createOrchestrationProjectionScope } from '../../crew/runtime-agent-orchestration-scope'
import { resolveDispatchParties } from '../../crew/orchestration-dispatch-context'
import type { RuntimeAgentOrchestrationDependencies } from '../../crew/runtime-agent-orchestration-projection'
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

let db: OrchestrationDb | undefined
afterEach(() => {
  db?.close()
  db = undefined
})

describe('handing a closed chat’s Runs over', () => {
  it('sends its workers’ reports, already pointed or still to come, to the chat that reads now', () => {
    const conn = new OrchestrationDb(':memory:')
    db = conn
    const own = conn.runs.createRun({
      objective: 'home work',
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: HOME
    })
    const room = conn.runs.createRun({
      objective: 'room work',
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: CLOSED
    })
    const task = conn.tasks.createTask({ runId: room.id, spec: 'work' })
    const dispatch = conn.dispatches.createDispatchContext({
      taskId: task.id,
      assigneeHandle: 'term_worker',
      creator: { kind: 'system' },
      maxDepth: Number.MAX_SAFE_INTEGER
    })
    // A report the closed chat was pointed at but never read.
    const pointed = conn.messages.insertMessage({
      runId: room.id,
      from: 'term_worker',
      to: dispatchReportMailbox(conn, dispatch),
      subject: 'done',
      type: 'worker_done'
    })
    conn.db
      .prepare("UPDATE messages SET delivered_at = datetime('now') WHERE id = ?")
      .run(pointed.id)

    expect(handOverCoordinatorChatRuns(conn, CLOSED, HOME)).toBe(true)

    expect(conn.runs.runsBoundToCoordinator(party(CLOSED))).toEqual([])
    expect(
      conn.runs
        .runsBoundToCoordinator(party(HOME))
        .map((run) => run.id)
        .toSorted()
    ).toEqual([own.id, room.id].toSorted())
    expect(currentRunCoordinatorOrcaSessionId(conn.runs.getRun(room.id)!)).toBe(HOME)
    expect(dispatchReportMailbox(conn, dispatch)).toBe(`run:${room.id}`)
    expect(conn.inbox.getMessageById(pointed.id)).toMatchObject({ read: 0, delivered_at: null })
    expect(handOverCoordinatorChatRuns(conn, CLOSED, HOME)).toBe(false)
  })

  it('reparents direct workers to the new coordinator after run-use or creator tab retirement', () => {
    const WORKER = testOrcaSessionId('7b0c4c55-1f7e-4c55-9d43-1b1a8c3c0a03')
    const SUB = testOrcaSessionId('7b0c4c55-1f7e-4c55-9d43-1b1a8c3c0a04')
    const makeScope = (retired: ReadonlySet<string>) =>
      createOrchestrationProjectionScope(null, {
        getSessionRecords: () => ({
          getRecord: () => null,
          listRecords: () => [],
          isSessionTabRetired: (id: string) => retired.has(id)
        }),
        getWorktreeId: () => null,
        getHandleForPaneKey: () => null,
        getPaneKey: () => null,
        getDispatchAuthority: () => null
      } as unknown as RuntimeAgentOrchestrationDependencies)

    const owningRun = {
      legacy: 0,
      consumer_generation: 2,
      coordinator_handle: null,
      coordinator_pane_key: null,
      coordinator_orca_session_id: HOME,
      coordinator_orca_session_id_generation: 2
    }
    const task = {
      created_by_pane_key: null,
      created_by_process_incarnation: null,
      created_by_run_generation: 1,
      creator_dispatch_id: null,
      creator_dispatch_run_id: null,
      creator_dispatch_pane_key: null,
      creator_dispatch_process_incarnation: null
    }
    const direct = {
      run_id: 'run_1',
      assignee_orca_session_id: WORKER,
      creator_orca_session_id: CLOSED,
      creator_dispatch_id: null
    }
    // Even while the displaced coordinator tab is still open, direct workers follow the new coordinator.
    expect(
      resolveDispatchParties(
        {} as RuntimeAgentOrchestrationDependencies,
        direct,
        task,
        owningRun,
        null,
        { handle: 'term_w', paneKey: chatPaneKey(WORKER) },
        makeScope(new Set())
      ).parent.paneKey
    ).toBe(chatPaneKey(HOME))

    // A live child sub-coordinator keeps owning its own nested worker.
    const subWorker = {
      run_id: 'run_1',
      assignee_orca_session_id: WORKER,
      creator_orca_session_id: SUB,
      creator_dispatch_id: 'ctx_sub'
    }
    expect(
      resolveDispatchParties(
        {} as RuntimeAgentOrchestrationDependencies,
        subWorker,
        task,
        owningRun,
        null,
        { handle: 'term_w', paneKey: chatPaneKey(WORKER) },
        makeScope(new Set())
      ).parent.paneKey
    ).toBe(chatPaneKey(SUB))

    // Once that sub-coordinator tab is retired, its worker falls back to the live Run coordinator.
    expect(
      resolveDispatchParties(
        {} as RuntimeAgentOrchestrationDependencies,
        subWorker,
        task,
        owningRun,
        null,
        { handle: 'term_w', paneKey: chatPaneKey(WORKER) },
        makeScope(new Set([SUB]))
      ).parent.paneKey
    ).toBe(chatPaneKey(HOME))
  })
})
