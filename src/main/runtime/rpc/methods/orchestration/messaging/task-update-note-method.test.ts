import { afterEach, describe, expect, it, vi } from 'vitest'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'
import {
  formatOrcaSessionAddress,
  isOrcaSessionId
} from '../../../../../../shared/agent-session/identity/orca-session-address'
import { peerCoordinatorCaller } from '../../../../orchestration/addressing/orchestration-caller-identity'

const CREATOR_SESSION = '11111111-1111-4111-8111-111111111111'
const WORKER_SESSION = '22222222-2222-4222-8222-222222222222'
const WORKER_HANDLE = 'term_worker'
const WORKER_PANE = 'tab_worker:bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const OTHER_WORKER_HANDLE = 'term_other'
const OTHER_WORKER_PANE = 'tab_other:cccccccc-cccc-4ccc-8ccc-cccccccccccc'
const STALE_HANDLE = 'term_stale_before_restart'
const REMINTED_HANDLE = 'term_reminted_after_restart'
const HOST_SCOPE = JSON.stringify({ kind: 'local', hostId: 'local' })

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
    const task = state.db.tasks.createTask({ spec })
    const { dispatch } = state.db.workerStarts.createStartingWorkerDispatch({
      creator: { kind: 'session', orcaSessionId: CREATOR_SESSION },
      maxDepth: 10,
      taskId: task.id,
      startOptions: { agent: 'codex' }
    })
    state.db.workerAuthority.prepareStartingWorkerAuthority({
      dispatchId: dispatch.id,
      handle,
      paneKey,
      processIncarnation: `runtime_test:${handle}:1`,
      worktreeId: 'repo_1::/tmp/wt',
      effects: [],
      setupState: 'not_applicable'
    })
    state.db.workerDispatches.markWorkerDispatchReady(dispatch.id)
    return { task, dispatch }
  }

  it('allows a coordinator to complete a task it dispatched to itself, refuses coordinator --note, and enforces worker ownership and bounds', async () => {
    const state = harness.setup()
    const { db, runtime, ctx } = state
    vi.spyOn(runtime.parts.records, 'getTerminalPaneKey').mockImplementation((handle) => {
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
    vi.spyOn(runtime.parts.mail, 'notifyMessageArrived').mockImplementation(() => {})

    // Self-dispatched coordinator task can still be completed via task-update --id T --status completed.
    const selfTask = db.tasks.createTask({ spec: 'Coordinator self-dispatched work' })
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
    expect(db.dispatches.getDispatchContextById(second.dispatch.id)?.progress_note).toBeNull()
  })

  describe('caller authority and senderPaneKey hardening', () => {
    function setupPaneRuntime(state: ReturnType<typeof harness.setup>) {
      const activePanes = new Map<string, string>([['term_coord', harness.coordinatorPaneKey]])
      const activeIncarnations = new Map<string, string>()
      vi.spyOn(state.runtime.parts.records, 'getTerminalPaneKey').mockImplementation(
        (handle) => activePanes.get(handle) ?? null
      )
      vi.spyOn(state.runtime.parts.records, 'getTerminalHandleForPaneKey').mockImplementation(
        (paneKey) => {
          for (const [handle, pane] of activePanes) {
            if (pane === paneKey) {
              return handle
            }
          }
          return null
        }
      )
      vi.spyOn(state.runtime.parts.records, 'getTerminalProcessIncarnation').mockImplementation(
        (handle) => activeIncarnations.get(handle) ?? null
      )
      return { activePanes, activeIncarnations }
    }

    it('refuses a stale handle with senderPaneKey against a context-only Dispatch (process_incarnation: null)', async () => {
      const state = harness.setup()
      setupPaneRuntime(state)
      const task = state.db.tasks.createTask({ spec: 'Context-only dispatch' })
      const dispatch = state.db.dispatches.createDispatchContext({
        taskId: task.id,
        assigneeHandle: WORKER_HANDLE,
        assigneePaneKey: WORKER_PANE,
        creator: { kind: 'system' },
        maxDepth: 10
      })

      await expect(
        harness.call(
          'orchestration.taskUpdate',
          { callerTerminalHandle: STALE_HANDLE, senderPaneKey: WORKER_PANE, note: 'spoofed note' },
          state.ctx
        )
      ).rejects.toMatchObject({ code: 'dispatch_inactive' })
      expect(state.db.dispatches.getDispatchContextById(dispatch.id)?.progress_note).toBeNull()
    })

    it('rejects a replacement process using the worker stale handle with worker_identity_changed before --id checks', async () => {
      const state = harness.setup()
      const { activePanes, activeIncarnations } = setupPaneRuntime(state)
      const replaced = startSupervisedWorker(state, STALE_HANDLE, WORKER_PANE, 'Replaced worker')
      state.db.db
        .prepare('UPDATE dispatch_contexts SET host_scope = ? WHERE id = ?')
        .run(HOST_SCOPE, replaced.dispatch.id)
      activePanes.set(REMINTED_HANDLE, WORKER_PANE)
      activeIncarnations.set(REMINTED_HANDLE, 'runtime_test:replacement:2')
      vi.spyOn(
        state.runtime.parts.records,
        'resolveTerminalHandleByProcessIncarnation'
      ).mockReturnValue(null)

      await expect(
        harness.call(
          'orchestration.taskUpdate',
          {
            callerTerminalHandle: STALE_HANDLE,
            senderPaneKey: WORKER_PANE,
            id: 'task_probe',
            note: 'probe'
          },
          {
            ...state.ctx,
            orchestrationCompatibilityEvidence: {
              terminalHandle: STALE_HANDLE,
              paneKey: WORKER_PANE
            }
          }
        )
      ).rejects.toMatchObject({ code: 'worker_identity_changed' })
      expect(
        state.db.dispatches.getDispatchContextById(replaced.dispatch.id)?.progress_note
      ).toBeNull()
    })

    it('admits surviving-PTY reminted workers without senderPaneKey, admits session workers, and refuses peer callers', async () => {
      const state = harness.setup()
      const { activePanes, activeIncarnations } = setupPaneRuntime(state)
      const inc = `runtime_test:${STALE_HANDLE}:1`
      const reminted = startSupervisedWorker(state, STALE_HANDLE, WORKER_PANE, 'Surviving PTY')
      state.db.db
        .prepare('UPDATE dispatch_contexts SET host_scope = ? WHERE id = ?')
        .run(HOST_SCOPE, reminted.dispatch.id)
      activePanes.set(REMINTED_HANDLE, WORKER_PANE)
      activeIncarnations.set(REMINTED_HANDLE, inc)
      vi.spyOn(
        state.runtime.parts.records,
        'resolveTerminalHandleByProcessIncarnation'
      ).mockImplementation((incarnation, hostScope) =>
        incarnation === inc && hostScope === HOST_SCOPE ? REMINTED_HANDLE : null
      )

      await expect(
        harness.call(
          'orchestration.taskUpdate',
          { callerTerminalHandle: STALE_HANDLE, note: 'surviving PTY progress' },
          {
            ...state.ctx,
            orchestrationCompatibilityEvidence: {
              terminalHandle: STALE_HANDLE,
              paneKey: WORKER_PANE
            }
          }
        )
      ).resolves.toMatchObject({
        dispatchId: reminted.dispatch.id,
        progressNote: 'surviving PTY progress'
      })
      expect(state.db.dispatches.getDispatchContextById(reminted.dispatch.id)?.progress_note).toBe(
        'surviving PTY progress'
      )

      if (!isOrcaSessionId(WORKER_SESSION)) {
        throw new Error('Expected valid worker session UUID')
      }
      const sessionAddress = formatOrcaSessionAddress(WORKER_SESSION)
      const sessionTask = state.db.tasks.createTask({ spec: 'Session worker task' })
      const sessionDispatch = state.db.dispatches.createDispatchContext({
        taskId: sessionTask.id,
        assigneeHandle: sessionAddress,
        creator: { kind: 'system' },
        maxDepth: 10
      })
      const method = harness.findMethod('orchestration.taskUpdate')
      const parsedSession = method.params?.parse({ note: 'session progress' })
      expect(
        method.handler(parsedSession, {
          ...state.ctx,
          orchestrationCaller: {
            address: sessionAddress,
            terminalHandle: null,
            paneKey: null,
            orcaSessionId: WORKER_SESSION,
            sessionId: WORKER_SESSION,
            workspaceId: 'repo_1::/tmp/wt'
          }
        })
      ).toMatchObject({
        dispatchId: sessionDispatch.id,
        progressNote: 'session progress'
      })
      expect(state.db.dispatches.getDispatchContextById(sessionDispatch.id)?.progress_note).toBe(
        'session progress'
      )

      const peerRun = state.db.peerRuns.admitPeerRun({
        peerFingerprint: 'peer_fp',
        peerRun: {
          conversationId: 'peer_conv_1',
          runId: 'home_run_1',
          label: 'Home Orca'
        }
      })
      const parsedPeer = method.params?.parse({ run: peerRun.run_id, note: 'peer note' })
      expect(() =>
        method.handler(parsedPeer, {
          ...state.ctx,
          orchestrationCaller: peerCoordinatorCaller(peerRun)
        })
      ).toThrowError(expect.objectContaining({ code: 'forbidden' }))
    })

    it('fences explicit dispatch on successor retry and rejects combining dispatch with status', async () => {
      const state = harness.setup()
      const { activePanes, activeIncarnations } = setupPaneRuntime(state)
      const inc = `runtime_test:${WORKER_HANDLE}:1`
      activePanes.set(WORKER_HANDLE, WORKER_PANE)
      activeIncarnations.set(WORKER_HANDLE, inc)
      vi.spyOn(state.runtime.parts.mail, 'notifyMessageArrived').mockImplementation(() => {})

      const first = startSupervisedWorker(state, WORKER_HANDLE, WORKER_PANE, 'Retried task')
      await harness.call(
        'orchestration.send',
        {
          from: WORKER_HANDLE,
          type: 'worker_done',
          subject: 'Failed',
          body: 'First attempt failed.',
          payload: JSON.stringify({
            taskId: first.task.id,
            dispatchId: first.dispatch.id,
            outcome: 'failed'
          })
        },
        state.ctx
      )
      if (!isOrcaSessionId(CREATOR_SESSION)) {
        throw new Error('Expected valid creator session UUID')
      }
      state.db.taskStatus.updateTaskStatus(first.task.id, 'ready')
      const successor = state.db.workerStarts.createStartingWorkerDispatch({
        creator: { kind: 'session', orcaSessionId: CREATOR_SESSION },
        maxDepth: 10,
        taskId: first.task.id,
        startOptions: { agent: 'codex' }
      })
      state.db.workerAuthority.prepareStartingWorkerAuthority({
        dispatchId: successor.dispatch.id,
        handle: WORKER_HANDLE,
        paneKey: WORKER_PANE,
        processIncarnation: inc,
        worktreeId: 'repo_1::/tmp/wt',
        effects: [],
        setupState: 'not_applicable'
      })
      state.db.workerDispatches.markWorkerDispatchReady(successor.dispatch.id)

      await expect(
        harness.call(
          'orchestration.taskUpdate',
          {
            id: first.task.id,
            dispatch: first.dispatch.id,
            note: 'stale attempt note',
            callerTerminalHandle: WORKER_HANDLE
          },
          state.ctx
        )
      ).rejects.toMatchObject({ code: 'dispatch_inactive' })
      expect(
        state.db.dispatches.getDispatchContextById(successor.dispatch.id)?.progress_note
      ).toBeNull()

      await expect(
        harness.call(
          'orchestration.taskUpdate',
          {
            id: first.task.id,
            dispatch: successor.dispatch.id,
            note: 'active successor note',
            callerTerminalHandle: WORKER_HANDLE
          },
          state.ctx
        )
      ).resolves.toMatchObject({
        dispatchId: successor.dispatch.id,
        progressNote: 'active successor note'
      })

      expect(() =>
        harness.findMethod('orchestration.taskUpdate').params?.parse({
          id: first.task.id,
          dispatch: successor.dispatch.id,
          status: 'completed'
        })
      ).toThrow(/cannot be combined with --status/)
    })
  })
})
