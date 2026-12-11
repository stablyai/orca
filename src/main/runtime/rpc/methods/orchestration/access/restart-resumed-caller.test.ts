import { afterEach, describe, expect, it } from 'vitest'
import { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { rebindRestartedWorkerTerminal } from '../../../../orchestration/db/worker-dispatch/worker-restart-resume'
import { restartResumedCallerHandle } from './restart-resumed-caller'

let db: OrchestrationDb | undefined
afterEach(() => db?.close())

const RESUMED_PANE = 'tab_new:leaf_new'
const RESUMED_PROCESS = 'pty-new:11111111-1111-4111-8111-111111111111'

/** A ready worker whose start recorded `handle` as its agent terminal, the one its brief names. */
function startedWorker(handle: string, paneKey: string, processIncarnation: string): string {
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
    handle,
    paneKey,
    processIncarnation,
    worktreeId: 'repo::/tmp/repo',
    setupState: 'not_applicable',
    effects: [{ kind: 'terminal', role: 'agent', action: 'created', id: handle }],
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
  return dispatch.id
}

/** A worker briefed as `term_brief_handle`, then relaunched after a restart as `term_resumed`. */
function relaunchedWorker(): OrchestrationDb {
  const dispatchId = startedWorker(
    'term_brief_handle',
    'tab_old:leaf_old',
    'pty-old:22222222-2222-4222-8222-222222222222'
  )
  rebind(dispatchId, 'term_resumed', RESUMED_PANE, RESUMED_PROCESS)
  return db!
}

function rebind(dispatchId: string, handle: string, paneKey: string, process: string): void {
  expect(
    rebindRestartedWorkerTerminal(db!, { dispatchId, handle, paneKey, processIncarnation: process })
  ).toBe(true)
}

const runtime = (
  orchestrationDb: OrchestrationDb,
  pane: { conversation?: string | null; process?: string } = {}
) => ({
  getAgentStatusRowsForPane: () =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the check reads only these fields.
    (pane.conversation === null
      ? []
      : [
          { providerSession: { key: 'session_id', id: pane.conversation ?? 'worker-conversation' } }
        ]) as never,
  getLiveTerminalPaneKey: (handle: string) => (handle === 'term_resumed' ? RESUMED_PANE : null),
  getTerminalHandleForPaneKey: (paneKey: string) =>
    paneKey === RESUMED_PANE ? 'term_resumed' : null,
  getTerminalProcessIncarnation: (handle: string) =>
    handle === 'term_resumed' ? (pane.process ?? RESUMED_PROCESS) : null,
  getExistingOrchestrationDb: () => orchestrationDb
})

/** The env of a call made inside the resumed terminal. */
const resumedEnv = { paneKey: RESUMED_PANE, terminalHandle: 'term_resumed' }

describe('restartResumedCallerHandle', () => {
  it('lets a relaunched worker report as its new terminal under its brief’s old handle', () => {
    const orchestrationDb = relaunchedWorker()
    expect(
      restartResumedCallerHandle(runtime(orchestrationDb), 'term_brief_handle', resumedEnv)
    ).toBe('term_resumed')
  })

  it('keeps a relaunched worker whose agent never reports its conversation', () => {
    const orchestrationDb = relaunchedWorker()
    expect(
      restartResumedCallerHandle(
        runtime(orchestrationDb, { conversation: null }),
        'term_brief_handle',
        resumedEnv
      )
    ).toBe('term_resumed')
  })

  it('still knows the brief’s handle after the worker was relaunched twice', () => {
    const dispatchId = startedWorker(
      'term_brief_handle',
      'tab_old:leaf_old',
      'pty-old:22222222-2222-4222-8222-222222222222'
    )
    rebind(
      dispatchId,
      'term_second',
      'tab_second:leaf_second',
      'pty-second:33333333-3333-4333-8333-333333333333'
    )
    rebind(dispatchId, 'term_resumed', RESUMED_PANE, RESUMED_PROCESS)
    expect(restartResumedCallerHandle(runtime(db!), 'term_brief_handle', resumedEnv)).toBe(
      'term_resumed'
    )
  })

  it('leaves another agent started in the resumed pane as it names itself', () => {
    const orchestrationDb = relaunchedWorker()
    expect(
      restartResumedCallerHandle(
        runtime(orchestrationDb, { conversation: 'another-agent' }),
        'term_brief_handle',
        resumedEnv
      )
    ).toBeNull()
  })

  it('leaves a stale handle the relaunched Dispatch never started in', () => {
    const orchestrationDb = relaunchedWorker()
    expect(
      restartResumedCallerHandle(runtime(orchestrationDb), 'term_someone_else', resumedEnv)
    ).toBeNull()
  })

  it('leaves a worker whose resume was offered but never rebound', () => {
    const dispatchId = startedWorker('term_resumed', RESUMED_PANE, RESUMED_PROCESS)
    db!.db
      .prepare(`UPDATE worker_dispatches SET stage = 'restart_offered' WHERE dispatch_id = ?`)
      .run(dispatchId)
    expect(restartResumedCallerHandle(runtime(db!), 'term_brief_handle', resumedEnv)).toBeNull()
  })

  it('leaves a caller in the pane once another process replaced the relaunched one', () => {
    const orchestrationDb = relaunchedWorker()
    expect(
      restartResumedCallerHandle(
        runtime(orchestrationDb, { process: 'pty-new:44444444-4444-4444-8444-444444444444' }),
        'term_brief_handle',
        resumedEnv
      )
    ).toBeNull()
  })

  it('leaves a caller whose env does not name the resumed terminal', () => {
    const orchestrationDb = relaunchedWorker()
    // An env still naming the stale handle is a surviving PTY, which exact-incarnation recovery owns.
    expect(
      restartResumedCallerHandle(runtime(orchestrationDb), 'term_brief_handle', {
        paneKey: RESUMED_PANE,
        terminalHandle: 'term_brief_handle'
      })
    ).toBeNull()
    expect(
      restartResumedCallerHandle(runtime(orchestrationDb), 'term_brief_handle', {
        paneKey: RESUMED_PANE
      })
    ).toBeNull()
  })

  it('leaves a worker that was never relaunched as it names itself', () => {
    startedWorker('term_resumed', RESUMED_PANE, RESUMED_PROCESS)
    expect(restartResumedCallerHandle(runtime(db!), 'term_brief_handle', resumedEnv)).toBeNull()
  })
})
