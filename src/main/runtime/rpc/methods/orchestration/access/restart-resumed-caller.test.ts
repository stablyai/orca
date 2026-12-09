import { afterEach, describe, expect, it } from 'vitest'
import { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { restartResumedCallerHandle } from './restart-resumed-caller'

let db: OrchestrationDb | undefined
afterEach(() => db?.close())

function resumedWorker(stage: string): OrchestrationDb {
  db = new OrchestrationDb(':memory:')
  const run = db.createRun({
    objective: 'reboot',
    coordinatorHandle: 'term_coordinator',
    coordinatorPaneKey: 'tab_c:leaf_c'
  })
  const task = db.createTask({ spec: 'keep working', runId: run.id })
  const { dispatch } = db.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    maxDepth: Number.MAX_SAFE_INTEGER,
    taskId: task.id,
    startOptions: { topology: 'current', agent: 'claude' }
  })
  db.prepareStartingWorkerAuthority({
    dispatchId: dispatch.id,
    handle: 'term_resumed',
    paneKey: 'tab_new:leaf_new',
    processIncarnation: 'pty-new:11111111-1111-4111-8111-111111111111',
    worktreeId: 'repo::/tmp/repo',
    setupState: 'not_applicable',
    effects: [],
    terminalOwnership: 'created'
  })
  db.markWorkerDispatchReady(dispatch.id)
  db.db
    .prepare('UPDATE worker_terminal_resources SET resume_session = ? WHERE owner_dispatch_id = ?')
    .run(
      JSON.stringify({
        agent: 'claude',
        providerSession: { key: 'session_id', id: 'worker-conversation' },
        connectionId: null
      }),
      dispatch.id
    )
  db.db
    .prepare('UPDATE worker_dispatches SET stage = ? WHERE dispatch_id = ?')
    .run(stage, dispatch.id)
  return db
}

const runtime = (orchestrationDb: OrchestrationDb, paneConversation = 'worker-conversation') => ({
  getAgentStatusRowsForPane: () =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the check reads only these fields.
    [{ providerSession: { key: 'session_id', id: paneConversation } }] as never,
  getLiveTerminalPaneKey: (handle: string) =>
    handle === 'term_resumed' ? 'tab_new:leaf_new' : null,
  getTerminalHandleForPaneKey: (paneKey: string) =>
    paneKey === 'tab_new:leaf_new' ? 'term_resumed' : null,
  getExistingOrchestrationDb: () => orchestrationDb
})

describe('restartResumedCallerHandle', () => {
  it('lets a resumed worker report as its new terminal under its brief’s old handle', () => {
    const orchestrationDb = resumedWorker('restart_resumed')
    expect(
      restartResumedCallerHandle(runtime(orchestrationDb), 'term_brief_handle', {
        paneKey: 'tab_new:leaf_new'
      })
    ).toBe('term_resumed')
  })

  it('leaves another agent started in the resumed pane as it names itself', () => {
    const orchestrationDb = resumedWorker('restart_resumed')
    expect(
      restartResumedCallerHandle(runtime(orchestrationDb, 'another-agent'), 'term_brief_handle', {
        paneKey: 'tab_new:leaf_new'
      })
    ).toBeNull()
  })

  it('lets an in-place replacement-rebound worker report under its brief’s old handle', () => {
    const orchestrationDb = resumedWorker('input_accepted')
    orchestrationDb.db
      .prepare('UPDATE dispatch_contexts SET consumer_generation = consumer_generation + 1')
      .run()
    expect(
      restartResumedCallerHandle(runtime(orchestrationDb), 'term_brief_handle', {
        paneKey: 'tab_new:leaf_new'
      })
    ).toBe('term_resumed')
  })

  it('leaves a worker that was never resumed as it names itself', () => {
    const orchestrationDb = resumedWorker('input_accepted')
    expect(
      restartResumedCallerHandle(runtime(orchestrationDb), 'term_brief_handle', {
        paneKey: 'tab_new:leaf_new'
      })
    ).toBeNull()
  })
})
