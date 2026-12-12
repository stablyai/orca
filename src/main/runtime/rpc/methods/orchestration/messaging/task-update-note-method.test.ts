import { afterEach, describe, expect, it, vi } from 'vitest'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'
import { readWorkerDock } from '../../../../orchestration/dock/worker-dock-read'
import { isOrcaSessionId } from '../../../../../../shared/agent-session/identity/orca-session-address'

const CREATOR_SESSION = '11111111-1111-4111-8111-111111111111'
const CREATOR_PARTY = `orca_session_id:${CREATOR_SESSION}`
const WORKER_HANDLE = 'term_worker'
const WORKER_PANE = 'tab_worker:bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const OTHER_WORKER_HANDLE = 'term_other'
const OTHER_WORKER_PANE = 'tab_other:cccccccc-cccc-4ccc-8ccc-cccccccccccc'

describe('orchestration.taskUpdate passive --note and self-dispatch invariants', () => {
  const harness = createOrchestrationRpcHarness()
  afterEach(() => {
    vi.restoreAllMocks()
    harness.cleanup()
  })

  function startSupervisedWorker(
    state: ReturnType<typeof harness.setup>,
    handle = WORKER_HANDLE,
    paneKey = WORKER_PANE,
    spec = 'Implement passive task notes'
  ) {
    if (!isOrcaSessionId(CREATOR_SESSION)) {
      throw new Error('Expected valid creator session UUID')
    }
    const task = state.db.createTask({ spec })
    const { dispatch } = state.db.createStartingWorkerDispatch({
      creator: { kind: 'session', orcaSessionId: CREATOR_SESSION },
      maxDepth: 10,
      taskId: task.id,
      startOptions: { agent: 'codex' }
    })
    state.db.prepareStartingWorkerAuthority({
      dispatchId: dispatch.id,
      handle,
      paneKey,
      processIncarnation: `runtime_test:${handle}:1`,
      worktreeId: 'repo_1::/tmp/wt',
      effects: [],
      setupState: 'not_applicable'
    })
    state.db.markWorkerDispatchReady(dispatch.id)
    return { task, dispatch }
  }

  it('records passive worker notes via task-update --note and worker send --type status without inserting mail or waking, while questions, replies, escalations, and worker_done still wake', async () => {
    const state = harness.setup()
    const { db, runtime, ctx, activeRunId } = state
    vi.spyOn(runtime, 'getTerminalPaneKey').mockImplementation((handle) =>
      handle === 'term_coord'
        ? harness.coordinatorPaneKey
        : handle === WORKER_HANDLE
          ? WORKER_PANE
          : null
    )
    const wakes: { to: string; type: string | undefined }[] = []
    vi.spyOn(runtime, 'notifyMessageArrived').mockImplementation((to, type) => {
      wakes.push({ to, type })
    })

    const { task, dispatch } = startSupervisedWorker(state)

    const receipt = await harness.call(
      'orchestration.taskUpdate',
      { callerTerminalHandle: WORKER_HANDLE, note: '  round 2 running on PR #49416  ' },
      ctx
    )
    expect(receipt).toMatchObject({
      task: { id: task.id, status: 'dispatched' },
      dispatchId: dispatch.id,
      progressNote: 'round 2 running on PR #49416'
    })

    expect(db.db.prepare('SELECT COUNT(*) AS count FROM messages').get()).toEqual({ count: 0 })
    expect(wakes).toEqual([])

    await expect(
      harness.call('orchestration.workerShow', { dispatch: dispatch.id }, ctx)
    ).resolves.toMatchObject({
      dispatch: {
        progressNote: 'round 2 running on PR #49416',
        progressUpdatedAt: expect.any(String)
      }
    })
    await expect(
      harness.call('orchestration.sessionWorkers', { session: CREATOR_SESSION }, ctx)
    ).resolves.toMatchObject({
      workers: [{ dispatchId: dispatch.id, progressNote: 'round 2 running on PR #49416' }]
    })
    expect(readWorkerDock(db, { party: CREATOR_PARTY, direction: 'around' }).rows).toMatchObject([
      { dispatchId: dispatch.id, progressNote: 'round 2 running on PR #49416' }
    ])

    // Worker `send --type status` to its own coordinator records passively on the dispatch and does not wake.
    const statusReceipt = await harness.call(
      'orchestration.send',
      {
        from: WORKER_HANDLE,
        to: `run:${activeRunId}`,
        type: 'status',
        subject: 'PR #49416 ready',
        body: 'All required checks passed.'
      },
      ctx
    )
    expect(statusReceipt).toMatchObject({
      recorded: {
        taskId: task.id,
        dispatchId: dispatch.id,
        progressNote: 'PR #49416 ready: All required checks passed.',
        progressUpdatedAt: expect.any(String)
      },
      messages: [],
      recipients: 0
    })
    expect(wakes).toEqual([])
    expect(db.db.prepare('SELECT COUNT(*) AS count FROM messages').get()).toEqual({ count: 0 })
    expect(readWorkerDock(db, { party: CREATOR_PARTY, direction: 'around' }).rows).toMatchObject([
      { dispatchId: dispatch.id, progressNote: 'PR #49416 ready: All required checks passed.' }
    ])

    // Negative control: a question wakes the coordinator, and reply --id wakes the worker.
    const asked = await harness.call(
      'orchestration.send',
      {
        from: WORKER_HANDLE,
        to: `run:${activeRunId}`,
        type: 'question',
        subject: 'Need decision',
        body: 'Keep the old flag?'
      },
      ctx
    )
    const askedId =
      asked &&
      typeof asked === 'object' &&
      'message' in asked &&
      asked.message &&
      typeof asked.message === 'object' &&
      'id' in asked.message &&
      typeof asked.message.id === 'string'
        ? asked.message.id
        : ''
    expect(askedId).toBeTruthy()
    expect(wakes).toEqual([{ to: `run:${activeRunId}`, type: 'question' }])
    await harness.call(
      'orchestration.reply',
      {
        id: askedId,
        from: 'term_coord',
        body: 'Drop the old flag.'
      },
      ctx
    )
    expect(wakes.at(-1)).toMatchObject({ to: `dispatch:${dispatch.id}` })

    // Negative control: an escalation wakes the coordinator.
    await harness.call(
      'orchestration.send',
      {
        from: WORKER_HANDLE,
        to: `run:${activeRunId}`,
        type: 'escalation',
        subject: 'Blocked on credentials',
        body: 'Cannot access staging.'
      },
      ctx
    )
    expect(wakes.at(-1)).toEqual({ to: `run:${activeRunId}`, type: 'escalation' })

    // Negative control: coordinator -> worker status still delivers as mail and wakes the worker.
    await harness.call(
      'orchestration.send',
      {
        from: 'term_coord',
        to: `dispatch:${dispatch.id}`,
        type: 'status',
        subject: 'Update',
        body: 'Credentials rotated.'
      },
      ctx
    )
    expect(wakes.at(-1)).toEqual({ to: `dispatch:${dispatch.id}`, type: 'status' })

    // Negative control: worker_done wakes the coordinator and clears the passive progress note.
    await harness.call(
      'orchestration.send',
      {
        from: WORKER_HANDLE,
        type: 'worker_done',
        subject: 'Done',
        body: 'Finished cleanly.',
        payload: JSON.stringify({
          taskId: task.id,
          dispatchId: dispatch.id,
          outcome: 'succeeded'
        })
      },
      ctx
    )
    expect(wakes.at(-1)).toEqual({ to: `run:${activeRunId}`, type: 'worker_done' })
    expect(db.getDispatchContextById(dispatch.id)).toMatchObject({
      progress_note: null,
      progress_updated_at: null
    })
  })

  it('clears the note when the dispatch settles, by worker_done or by failure', async () => {
    const state = harness.setup()
    const { db, runtime, ctx } = state
    vi.spyOn(runtime, 'getTerminalPaneKey').mockImplementation((handle) =>
      handle === WORKER_HANDLE
        ? WORKER_PANE
        : handle === OTHER_WORKER_HANDLE
          ? OTHER_WORKER_PANE
          : null
    )
    vi.spyOn(runtime, 'notifyMessageArrived').mockImplementation(() => {})
    const done = startSupervisedWorker(state, WORKER_HANDLE, WORKER_PANE, 'Task A')
    const failed = startSupervisedWorker(state, OTHER_WORKER_HANDLE, OTHER_WORKER_PANE, 'Task B')
    for (const handle of [WORKER_HANDLE, OTHER_WORKER_HANDLE]) {
      await harness.call(
        'orchestration.taskUpdate',
        { callerTerminalHandle: handle, note: 'running checks' },
        ctx
      )
    }

    await harness.call(
      'orchestration.send',
      {
        from: WORKER_HANDLE,
        type: 'worker_done',
        subject: 'Done',
        body: 'Finished task A.',
        payload: JSON.stringify({
          taskId: done.task.id,
          dispatchId: done.dispatch.id,
          outcome: 'succeeded'
        })
      },
      ctx
    )
    db.failDispatch(failed.dispatch.id, 'process exited', { workerProcessExited: true })

    for (const { dispatch } of [done, failed]) {
      expect(db.getDispatchContextById(dispatch.id)).toMatchObject({
        progress_note: null,
        progress_updated_at: null
      })
    }
  })

  it('allows a coordinator to complete a task it dispatched to itself, refuses coordinator --note, and enforces worker ownership and bounds', async () => {
    const state = harness.setup()
    const { db, runtime, ctx } = state
    vi.spyOn(runtime, 'getTerminalPaneKey').mockImplementation((handle) => {
      if (handle === 'term_coord') {
        return harness.coordinatorPaneKey
      }
      if (handle === WORKER_HANDLE) {
        return WORKER_PANE
      }
      if (handle === OTHER_WORKER_HANDLE) {
        return OTHER_WORKER_PANE
      }
      return null
    })
    vi.spyOn(runtime, 'notifyMessageArrived').mockImplementation(() => {})

    // Self-dispatched coordinator task can still be completed via task-update --id T --status completed.
    const selfTask = db.createTask({ spec: 'Coordinator self-dispatched work' })
    await harness.call(
      'orchestration.dispatch',
      { task: selfTask.id, to: 'term_coord', from: 'term_coord' },
      ctx
    )
    await expect(
      harness.call(
        'orchestration.taskUpdate',
        { id: selfTask.id, status: 'completed', callerTerminalHandle: 'term_coord' },
        ctx
      )
    ).resolves.toMatchObject({
      task: { id: selfTask.id, status: 'completed' }
    })

    const first = startSupervisedWorker(state, WORKER_HANDLE, WORKER_PANE, 'Task A')
    const second = startSupervisedWorker(state, OTHER_WORKER_HANDLE, OTHER_WORKER_PANE, 'Task B')

    // Coordinator --note is refused even with --id naming an active worker task.
    await expect(
      harness.call(
        'orchestration.taskUpdate',
        { id: first.task.id, note: 'coordinator note', callerTerminalHandle: 'term_coord' },
        ctx
      )
    ).rejects.toMatchObject({ code: 'forbidden' })

    // Worker A cannot set --note on Worker B's task.
    await expect(
      harness.call(
        'orchestration.taskUpdate',
        { id: second.task.id, note: 'wrong target', callerTerminalHandle: WORKER_HANDLE },
        ctx
      )
    ).rejects.toMatchObject({ code: 'sender_not_assignee' })

    // Zod rejects >500 chars and status+note combinations.
    expect(() =>
      harness.findMethod('orchestration.taskUpdate').params?.parse({
        callerTerminalHandle: WORKER_HANDLE,
        note: 'x'.repeat(501)
      })
    ).toThrow(/at most 500 characters/)
    expect(() =>
      harness.findMethod('orchestration.taskUpdate').params?.parse({
        id: first.task.id,
        status: 'dispatched',
        note: 'combined'
      })
    ).toThrow(/cannot be combined with --status/)

    // Settled worker cannot record passive notes after worker_done.
    await harness.call(
      'orchestration.send',
      {
        from: WORKER_HANDLE,
        type: 'worker_done',
        subject: 'Done',
        body: 'Finished task A.',
        payload: JSON.stringify({
          taskId: first.task.id,
          dispatchId: first.dispatch.id,
          outcome: 'succeeded'
        })
      },
      ctx
    )
    await expect(
      harness.call(
        'orchestration.taskUpdate',
        { callerTerminalHandle: WORKER_HANDLE, note: 'late note' },
        ctx
      )
    ).rejects.toMatchObject({ code: 'dispatch_inactive' })
    expect(db.getDispatchContextById(second.dispatch.id)?.progress_note).toBeNull()
  })

  it('emits progress-only worker status notices, keeps child status to a settled parent passive, and preserves legacy federated replies', async () => {
    const state = harness.setup()
    const { db, runtime, ctx, activeRunId } = state
    const changes: { dispatchId: string | null; change: string }[] = []
    db.workerStatusListener = (dispatchId, change) => {
      changes.push({ dispatchId, change })
    }
    vi.spyOn(runtime, 'getTerminalPaneKey').mockImplementation((handle) =>
      handle === WORKER_HANDLE
        ? WORKER_PANE
        : handle === OTHER_WORKER_HANDLE
          ? OTHER_WORKER_PANE
          : null
    )
    const wakes: { to: string; type: string | undefined }[] = []
    vi.spyOn(runtime, 'notifyMessageArrived').mockImplementation((to, type) => {
      wakes.push({ to, type })
    })

    const parent = startSupervisedWorker(state, WORKER_HANDLE, WORKER_PANE, 'Parent task')
    const childTask = db.createTask({ spec: 'Child task' })
    const { dispatch: child } = db.createStartingWorkerDispatch({
      creator: { kind: 'terminal', handle: WORKER_HANDLE, paneKey: WORKER_PANE },
      maxDepth: 10,
      taskId: childTask.id,
      startOptions: { agent: 'codex' }
    })
    db.prepareStartingWorkerAuthority({
      dispatchId: child.id,
      handle: OTHER_WORKER_HANDLE,
      paneKey: OTHER_WORKER_PANE,
      processIncarnation: `runtime_test:${OTHER_WORKER_HANDLE}:1`,
      worktreeId: 'repo_1::/tmp/wt-child',
      effects: [],
      setupState: 'not_applicable'
    })
    db.markWorkerDispatchReady(child.id)
    changes.length = 0

    // A working worker takes `--item` only for an item it is linked to; item 12 is not one.
    vi.spyOn(runtime.botItems, 'store').mockReturnValue({
      byNumber: async () => ({ uid: 'item-12', number: 12 }),
      get: async () => undefined,
      itemsLinking: async () => []
    } as unknown as ReturnType<typeof runtime.botItems.store>)
    await expect(
      harness.call(
        'orchestration.send',
        {
          from: OTHER_WORKER_HANDLE,
          to: `dispatch:${parent.dispatch.id}`,
          type: 'status',
          subject: 'Work for the item',
          item: '12'
        },
        ctx
      )
    ).rejects.toMatchObject({
      code: 'invalid_argument',
      message: expect.stringContaining('is not linked to item 12')
    })
    expect(db.getDispatchContextById(child.id)?.progress_note).toBeNull()
    expect(wakes).toEqual([])

    // Child sends status to its settled parent: records passively on child, never starts a follow-up.
    db.failDispatch(parent.dispatch.id, 'done', { workerProcessExited: true })
    changes.length = 0
    await expect(
      harness.call(
        'orchestration.send',
        {
          from: OTHER_WORKER_HANDLE,
          to: `dispatch:${parent.dispatch.id}`,
          type: 'status',
          subject: 'Still building'
        },
        ctx
      )
    ).resolves.toMatchObject({
      recorded: { taskId: childTask.id, dispatchId: child.id, progressNote: 'Still building' }
    })
    expect(wakes).toEqual([])
    expect(changes).toEqual([{ dispatchId: child.id, change: 'progress' }])

    // Threaded status answer (--thread-id) is never intercepted as passive and still wakes the asker.
    await harness.call(
      'orchestration.send',
      {
        from: OTHER_WORKER_HANDLE,
        to: `run:${activeRunId}`,
        type: 'status',
        threadId: 'msg_open_question_1',
        subject: 'Re: Question',
        body: 'Yes, keep the flag.'
      },
      ctx
    )
    expect(wakes).toEqual([{ to: `run:${activeRunId}`, type: 'status' }])

    // Federated relay: non-reply status records passively (read=1, progress change); legacy reply with threadId stays unread (read=0).
    if (!activeRunId) {
      throw new Error('Expected activeRunId')
    }
    const fedTask = db.createTask({ runId: activeRunId, spec: 'Remote task' })
    const { dispatch: fed } = db.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: 10,
      taskId: fedTask.id,
      startOptions: { agent: 'codex' },
      federation: {
        environmentId: 'env_remote',
        environmentName: 'remote',
        peerFingerprint: 'fp_remote',
        protocolVersion: 3
      }
    })
    db.reconcileFederatedWorkerStart({
      dispatchId: fed.id,
      state: 'ready',
      stage: 'remote_input_accepted',
      worktreeId: 'repo_1::/tmp/wt-remote',
      terminalHandle: 'term_remote'
    })
    changes.length = 0

    const passiveImported = db.importFederatedRelayItem({
      dispatchId: fed.id,
      sequence: 1,
      message: {
        id: 'msg_fed_status_1',
        runId: activeRunId,
        from: `dispatch:${fed.id}`,
        to: `run:${activeRunId}`,
        subject: 'Compiling',
        body: 'Step 2 of 3',
        type: 'status',
        priority: 'normal'
      },
      lifecycle: { kind: 'none' }
    })
    expect(passiveImported.message.read).toBe(1)
    expect(db.getDispatchContextById(fed.id)?.progress_note).toBe('Compiling: Step 2 of 3')
    expect(changes).toEqual([{ dispatchId: fed.id, change: 'progress' }])

    const legacyReplyImported = db.importFederatedRelayItem({
      dispatchId: fed.id,
      sequence: 2,
      message: {
        id: 'msg_fed_legacy_reply_2',
        runId: activeRunId,
        from: `dispatch:${fed.id}`,
        to: `run:${activeRunId}`,
        subject: 'Re: Question',
        body: 'Use the new flag.',
        type: 'status',
        priority: 'normal',
        threadId: 'msg_orig_question'
      },
      lifecycle: { kind: 'none' }
    })
    expect(legacyReplyImported.message.read).toBe(0)
  })
})
