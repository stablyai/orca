import { afterEach, expect, it, vi } from 'vitest'
import { deriveRemoteRuntimeTerminalCreateHandle } from '../../../../terminal/identity/remote-runtime-terminal-create-identity'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'

const harness = createOrchestrationRpcHarness()

afterEach(() => {
  vi.restoreAllMocks()
  harness.cleanup()
})

const WORKTREE_ID = 'repo_1::/tmp/dispatch-assignee'
const LOCAL_HANDLE = 'term_f42a8628-8eb1-4dc6-a7cd-19a3d309671e'

it.each(['term_f42a8628', 'term_f42a', LOCAL_HANDLE])(
  'leaves the task ready when %s has no terminal identity',
  async (handle) => {
    const { db, ctx } = harness.setup()
    const task = db.createTask({ spec: 'Report a blocker' })
    await expect(
      harness.call('orchestration.dispatch', { task: task.id, to: handle }, ctx)
    ).rejects.toMatchObject({ code: 'invalid_argument' })
    expect(db.getDispatchContext(task.id)).toBeUndefined()
    expect(db.getTask(task.id)?.status).toBe('ready')
  }
)

it.each([
  { worker: LOCAL_HANDLE, connectionId: null, hostScope: { kind: 'local', hostId: 'local' } },
  {
    worker: deriveRemoteRuntimeTerminalCreateHandle('paired-client', WORKTREE_ID, 'create-1'),
    connectionId: 'ssh-destination',
    hostScope: { kind: 'ssh', targetId: 'ssh-destination' }
  }
])(
  'allows a bound $hostScope.kind terminal to escalate after dispatch',
  async ({ worker, connectionId, hostScope }) => {
    const { db, runtime, ctx, activeRunId } = harness.setup()
    const task = db.createTask({ spec: 'Report a blocker' })
    vi.spyOn(runtime, 'notifyMessageArrived').mockImplementation(() => {})
    runtime.registerPty('pty_worker', WORKTREE_ID, connectionId)
    runtime.registerPreAllocatedHandleForPty('pty_worker', worker)
    await harness.call('orchestration.dispatch', { task: task.id, to: worker }, ctx)
    const dispatch = db.getDispatchContext(task.id)
    expect(dispatch?.assignee_handle).toBe(worker)
    expect(dispatch?.host_scope).toBe(JSON.stringify(hostScope))
    expect(db.getWorkerDispatch(dispatch!.id)).toBeUndefined()

    await expect(
      harness.call(
        'orchestration.send',
        {
          from: worker,
          to: `run:${activeRunId}`,
          type: 'escalation',
          subject: 'Build blocked',
          payload: JSON.stringify({ taskId: task.id, dispatchId: dispatch!.id })
        },
        ctx
      )
    ).resolves.toMatchObject({ message: { type: 'escalation', subject: 'Build blocked' } })
  }
)
