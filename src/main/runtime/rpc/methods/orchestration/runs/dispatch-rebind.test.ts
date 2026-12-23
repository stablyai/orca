import { afterEach, expect, it, vi } from 'vitest'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'
import { createRootDispatch } from '../../../../orchestration/db/root-dispatch-test-fixture'

const h = createOrchestrationRpcHarness()
afterEach(() => h.cleanup())

function setup() {
  const { db, runtime, ctx } = h.setup()
  const panes = new Map([
    ['term_coord', h.coordinatorPaneKey],
    ['term_old', 'tab_old:11111111-1111-4111-8111-111111111111'],
    ['term_new', 'tab_new:22222222-2222-4222-8222-222222222222'],
    ['term_other', 'tab_other:33333333-3333-4333-8333-333333333333']
  ])
  const scope = { kind: 'local', hostId: 'local' } as const
  const incarnation = (handle: string) => `runtime_test:${handle}:1`
  vi.mocked(runtime.getTerminalPaneKey).mockImplementation((handle) => panes.get(handle) ?? null)
  vi.spyOn(runtime, 'getOrchestrationDispatchAuthority').mockImplementation((handle) =>
    panes.has(handle)
      ? {
          runtimeId: 'runtime_test',
          terminalHandle: handle,
          ptyId: handle,
          worktreeId: handle === 'term_other' ? 'another' : 'wt',
          processIncarnation: incarnation(handle),
          paneKey: panes.get(handle) ?? null,
          launchTokenHash: handle,
          hostScope: scope
        }
      : null
  )
  vi.spyOn(runtime, 'verifyOrchestrationCompatibilityCaller').mockImplementation((evidence) => {
    const handle = evidence?.terminalHandle
    const paneKey = handle && panes.get(handle)
    return handle && paneKey
      ? {
          terminalHandle: handle,
          paneKey,
          hostScope: scope,
          launchTokenHash: handle,
          processIncarnation: incarnation(handle)
        }
      : null
  })
  vi.spyOn(runtime, 'deliverPendingMessagesForHandle').mockImplementation(() => {})
  const task = db.createTask({ spec: 'handoff' })
  const dispatch = createRootDispatch(
    db,
    task.id,
    'term_old',
    panes.get('term_old'),
    undefined,
    incarnation('term_old')
  )
  const rebind = (terminalHandle: string, to = 'term_new') =>
    h.call(
      'orchestration.dispatchRebind',
      { dispatch: dispatch.id, to },
      { ...ctx, orchestrationCompatibilityEvidence: { terminalHandle } }
    )
  return { db, ctx, dispatch, task, panes, rebind, runtime }
}

it('fences the old terminal and lets the successor settle the original task', async () => {
  const { db, dispatch, panes, task, rebind, ctx } = setup()
  await rebind('term_old')
  expect(db.getDispatchContextById(dispatch.id)).toMatchObject({
    assignee_handle: 'term_new',
    consumer_generation: dispatch.consumer_generation + 1
  })
  expect(db.getActiveDispatchForTerminal('term_old', panes.get('term_old'))).toBeUndefined()
  panes.delete('term_old')
  await h.call(
    'orchestration.send',
    {
      from: 'term_new',
      type: 'worker_done',
      subject: 'done',
      payload: JSON.stringify({ taskId: task.id, dispatchId: dispatch.id, outcome: 'succeeded' })
    },
    ctx
  )
  expect(db.getTask(task.id)?.status).toBe('completed')
  expect(db.getDispatchContextById(dispatch.id)?.status).toBe('completed')
})

it('keeps the original binding on failed handoffs', async () => {
  const { db, rebind, dispatch } = setup()
  for (const [caller, to, code] of [
    ['unknown', 'term_new', 'no_active_sender_terminal'],
    ['term_other', 'term_new', 'consumer_fenced'],
    ['term_old', 'term_other', 'invalid_argument'],
    ['term_coord', 'unknown', 'stable_pane_required'],
    ['term_old', 'term_old', 'invalid_argument']
  ]) {
    await expect(rebind(caller, to)).rejects.toMatchObject({ code })
  }
  expect(db.getDispatchContextById(dispatch.id)).toEqual(dispatch)
})

it('cancels the previous dispatch waiters before delivering pending mail to the successor', async () => {
  const { runtime, dispatch, rebind } = setup()
  const cancel = vi.spyOn(runtime, 'cancelMessageWaiters').mockImplementation(() => {})
  const deliver = vi.mocked(runtime.deliverPendingMessagesForHandle)
  await rebind('term_old')
  expect(cancel).toHaveBeenCalledWith(`dispatch:${dispatch.id}`)
  const deliverOrder = deliver.mock.invocationCallOrder.at(-1)
  expect(deliverOrder).toBeDefined()
  expect(cancel.mock.invocationCallOrder[0]).toBeLessThan(deliverOrder!) // SAFETY: toBeDefined above proves the delivery was recorded
})

it('moves the worker list and leaves an externally launched terminal outside automatic release', async () => {
  const { db, rebind, dispatch, panes } = setup()
  db.db
    .prepare(
      "INSERT INTO worker_dispatches (dispatch_id,state,worktree_id,agent_terminal_handle) VALUES (?, 'ready','wt','term_old')"
    )
    .run(dispatch.id)
  db.createWorkerTerminalResourceStatement({
    dispatchId: dispatch.id,
    worktreeId: 'wt',
    terminalHandle: 'term_old',
    paneKey: panes.get('term_old') ?? null,
    processIncarnation: 'runtime_test:term_old:1',
    ownership: 'owned'
  })
  await rebind('term_coord')
  expect(db.getWorkerDispatch(dispatch.id)?.agent_terminal_handle).toBe('term_new')
  expect(db.getWorkerTerminalResourceByOwner(dispatch.id)).toMatchObject({
    terminal_handle: 'term_new',
    ownership_state: 'external'
  })
})
import {
  createRuntime,
  registerSecondPane,
  WORKTREE_ID,
  PTY_ID,
  PANE_KEY,
  TERMINAL_HANDLE,
  LAUNCH_TOKEN,
  SECOND_PANE_KEY,
  SECOND_TERMINAL_HANDLE,
  SECOND_LAUNCH_TOKEN
} from '../../../../orchestration/mailbox/terminal-pointer/orchestration-mailbox-notification-test-harness'
import { tmpdir } from 'node:os'
vi.mock('electron', () => ({
  app: { getPath: () => tmpdir(), isPackaged: false },
  BrowserWindow: { fromId: () => null },
  ipcMain: { on: vi.fn(), removeListener: vi.fn() },
  webContents: { fromId: () => null }
}))

it('preserves a supervised worker through the old PTY exit and accepts the successor report', async () => {
  const { db } = h.setup()
  const { runtime } = await createRuntime(db)
  await registerSecondPane(runtime)
  const task = db.createTask({ spec: 'real handoff' })
  const { dispatch } = db.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    maxDepth: 5,
    taskId: task.id,
    startOptions: { topology: 'current', agent: 'codex' }
  })
  db.prepareStartingWorkerAuthority({
    dispatchId: dispatch.id,
    handle: TERMINAL_HANDLE,
    paneKey: PANE_KEY,
    processIncarnation: `${PTY_ID}:mailbox-incarnation`,
    worktreeId: WORKTREE_ID,
    setupState: 'not_applicable',
    effects: [],
    terminalOwnership: 'created'
  })
  db.markWorkerDispatchReady(dispatch.id)
  const params = { dispatch: dispatch.id, to: SECOND_TERMINAL_HANDLE }
  const evidence = { terminalHandle: TERMINAL_HANDLE, paneKey: PANE_KEY, launchToken: LAUNCH_TOKEN }
  const call = (launchToken: string) =>
    h.call('orchestration.dispatchRebind', params, {
      runtime,
      orchestrationCompatibilityEvidence: { ...evidence, launchToken }
    })
  await expect(call('wrong')).rejects.toMatchObject({ code: 'no_active_sender_terminal' })
  await call(LAUNCH_TOKEN)
  await runtime.onPtyExit(PTY_ID, 0, 'mailbox-incarnation', { hostExitConfirmed: true })
  expect(db.getDispatchContextById(dispatch.id)).toMatchObject({
    status: 'dispatched',
    assignee_handle: SECOND_TERMINAL_HANDLE
  })
  expect(db.getWorkerDispatch(dispatch.id)?.agent_terminal_handle).toBe(SECOND_TERMINAL_HANDLE)
  expect(db.getWorkerTerminalResourceByOwner(dispatch.id)).toMatchObject({
    terminal_handle: SECOND_TERMINAL_HANDLE,
    ownership_state: 'external'
  })
  const successor = {
    runtime,
    orchestrationCompatibilityEvidence: {
      terminalHandle: SECOND_TERMINAL_HANDLE,
      paneKey: SECOND_PANE_KEY,
      launchToken: SECOND_LAUNCH_TOKEN
    }
  }
  const payload = JSON.stringify({ taskId: task.id, dispatchId: dispatch.id })
  await h.call(
    'orchestration.send',
    { from: SECOND_TERMINAL_HANDLE, type: 'heartbeat', subject: 'pulse', payload },
    successor
  )
  expect(db.getDispatchContextById(dispatch.id)?.last_heartbeat_at).toBeTruthy()
  const sent = await h.call(
    'orchestration.send',
    {
      from: SECOND_TERMINAL_HANDLE,

      type: 'status',
      subject: 'handed off',
      payload
    },
    successor
  )
  expect(sent).toMatchObject({
    recorded: { dispatchId: dispatch.id, taskId: task.id, progressNote: 'handed off' },
    recipients: 0
  })
  expect(db.getDispatchContextById(dispatch.id)).toMatchObject({
    assignee_handle: SECOND_TERMINAL_HANDLE,
    progress_note: 'handed off'
  })
  const list = await h.call('orchestration.workerList', {}, { runtime })
  expect(JSON.stringify(list)).toContain(SECOND_TERMINAL_HANDLE)
  await h.call(
    'orchestration.send',
    {
      from: SECOND_TERMINAL_HANDLE,
      type: 'worker_done',
      subject: 'done',
      payload: JSON.stringify({ taskId: task.id, dispatchId: dispatch.id, outcome: 'succeeded' })
    },
    successor
  )
  expect(db.getTask(task.id)?.status).toBe('completed')
  expect(db.getWorkerDispatch(dispatch.id)?.state).toBe('succeeded')
})
