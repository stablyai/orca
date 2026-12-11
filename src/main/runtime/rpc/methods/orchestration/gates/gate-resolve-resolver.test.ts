import { afterEach, describe, expect, it, vi } from 'vitest'
import { DESKTOP_RPC_CALLER, LOCAL_CLI_RPC_CALLER } from '../../../callers/rpc-caller-identity'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'

const WORKER_HANDLE = 'term_worker'
const WORKER_PANE = 'tab_worker:bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const AUTHORITY = 'Only the coordinator bound to that Run may resolve it'

describe('gate-resolve records the resolver and refuses an unbound caller', () => {
  const harness = createOrchestrationRpcHarness()
  afterEach(() => {
    vi.restoreAllMocks()
    harness.cleanup()
  })

  it('records a CLI coordinator as terminal, keeps that resolver on replay, and lists it', async () => {
    const { db, ctx, activeRunId } = harness.setup()
    const task = db.createTask({ spec: 'needs one decision' })
    const gate = db.createGate({ taskId: task.id, question: 'Ship?' })

    const resolved = await harness.call(
      'orchestration.gateResolve',
      { id: gate.id, resolution: 'yes' },
      { ...ctx, caller: LOCAL_CLI_RPC_CALLER }
    )
    const stamped = db.getGate(gate.id)
    const replayed = await harness.call(
      'orchestration.gateResolve',
      { id: gate.id, resolution: 'yes' },
      { ...ctx, caller: LOCAL_CLI_RPC_CALLER }
    )
    const listed = await harness.call('orchestration.gateList', {}, ctx)

    const resolver = {
      kind: 'terminal',
      handle: 'term_coord',
      dispatch_id: null,
      run_id: activeRunId
    }
    expect(resolved).toMatchObject({
      gate: { status: 'resolved', resolution: 'yes', resolved_by: resolver }
    })
    expect(stamped?.resolved_at).toEqual(expect.stringMatching(/^\d{4}-\d{2}-\d{2}/))
    expect(replayed).toMatchObject({
      gate: { resolved_by: resolver, resolved_at: stamped?.resolved_at }
    })
    expect(db.getGate(gate.id)?.resolved_by).toBe(stamped?.resolved_by)
    expect(listed).toMatchObject({ gates: [{ id: gate.id, resolved_by: resolver }] })
    await expect(
      harness.call(
        'orchestration.gateResolve',
        { id: gate.id, resolution: 'no' },
        { ...ctx, caller: LOCAL_CLI_RPC_CALLER }
      )
    ).rejects.toMatchObject({ code: 'answer_conflict' })
    expect(db.getGate(gate.id)?.resolved_by).toContain('"kind":"terminal"')
  })

  it('records a desktop window as the board', async () => {
    const { db, ctx, activeRunId } = harness.setup()
    const task = db.createTask({ spec: 'needs one decision' })
    const gate = db.createGate({ taskId: task.id, question: 'Ship?' })

    const resolved = await harness.call(
      'orchestration.gateResolve',
      { id: gate.id, resolution: 'yes' },
      { ...ctx, caller: DESKTOP_RPC_CALLER }
    )

    expect(resolved).toMatchObject({
      gate: {
        resolved_by: { kind: 'board', handle: 'term_coord', dispatch_id: null, run_id: activeRunId }
      }
    })
  })

  it('records a person on a paired device as the board and that device\'s agent CLI as a terminal', async () => {
    const { db, ctx, activeRunId } = harness.setup()
    const task = db.createTask({ spec: 'needs one decision' })
    const personGate = db.createGate({ taskId: task.id, question: 'Ship?' })
    const person = await harness.call(
      'orchestration.gateResolve',
      { id: personGate.id, resolution: 'yes' },
      { ...ctx, caller: { kind: 'paired-device', deviceId: 'device_person' } }
    )
    const agentTask = db.createTask({ spec: 'needs another decision' })
    const agentGate = db.createGate({ taskId: agentTask.id, question: 'Ship the agent path?' })
    const agent = await harness.call(
      'orchestration.gateResolve',
      { id: agentGate.id, resolution: 'yes' },
      { ...ctx, caller: { kind: 'paired-device', deviceId: 'device_agent', agent: true } }
    )

    const shared = { handle: 'term_coord', dispatch_id: null, run_id: activeRunId }
    expect(person).toMatchObject({ gate: { resolved_by: { kind: 'board', ...shared } } })
    expect(agent).toMatchObject({ gate: { resolved_by: { kind: 'terminal', ...shared } } })
  })

  it('records a bound coordinator who also works a Dispatch as dispatch', async () => {
    const { db, ctx, activeRunId } = harness.setup()
    const other = db.createRun({
      objective: 'elsewhere',
      coordinatorHandle: 'term_boss',
      coordinatorPaneKey: 'tab_boss:cccccccc-cccc-4ccc-8ccc-cccccccccccc'
    })
    const worked = db.createTask({ runId: other.id, spec: 'worked elsewhere' })
    const dispatch = db.createDispatchContext({
      taskId: worked.id,
      assigneeHandle: 'term_coord',
      creator: { kind: 'terminal', handle: 'term_boss' },
      maxDepth: 1
    })
    const task = db.createTask({ spec: 'needs one decision' })
    const gate = db.createGate({ taskId: task.id, question: 'Ship?' })

    const resolved = await harness.call(
      'orchestration.gateResolve',
      { id: gate.id, resolution: 'yes' },
      { ...ctx, caller: LOCAL_CLI_RPC_CALLER }
    )

    expect(resolved).toMatchObject({
      gate: {
        resolved_by: {
          kind: 'dispatch',
          handle: 'term_coord',
          dispatch_id: dispatch.id,
          run_id: activeRunId
        }
      }
    })
  })

  it('refuses an unbound caller with run_required and leaves the gate pending', async () => {
    const { db, ctx } = harness.setup(false)
    const run = db.createRun({
      objective: 'someone else',
      coordinatorHandle: 'term_boss',
      coordinatorPaneKey: 'tab_boss:cccccccc-cccc-4ccc-8ccc-cccccccccccc'
    })
    const task = db.createTask({ runId: run.id, spec: 'needs one decision' })
    const gate = db.createGate({ taskId: task.id, question: 'Ship?' })

    await expect(
      harness.call(
        'orchestration.gateResolve',
        { id: gate.id, resolution: 'yes', from: 'term_coord' },
        { ...ctx, caller: LOCAL_CLI_RPC_CALLER }
      )
    ).rejects.toMatchObject({ code: 'run_required', message: expect.stringContaining(AUTHORITY) })
    expect(db.getGate(gate.id)?.status).toBe('pending')
  })

  it('refuses a worker of the Run with run_required that names the Dispatch', async () => {
    const { db, runtime, ctx } = harness.setup()
    vi.spyOn(runtime, 'getTerminalPaneKey').mockImplementation((handle) =>
      handle === 'term_coord'
        ? harness.coordinatorPaneKey
        : handle === WORKER_HANDLE
          ? WORKER_PANE
          : null
    )
    const worked = db.createTask({ spec: 'in progress' })
    const dispatch = db.createDispatchContext({
      taskId: worked.id,
      assigneeHandle: WORKER_HANDLE,
      creator: { kind: 'terminal', handle: 'term_coord' },
      maxDepth: 1
    })
    const task = db.createTask({ spec: 'needs one decision' })
    const gate = db.createGate({ taskId: task.id, question: 'Ship?' })

    const dispatchId = dispatch.id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    await expect(
      harness.call(
        'orchestration.gateResolve',
        { id: gate.id, resolution: 'yes', from: WORKER_HANDLE },
        { ...ctx, caller: LOCAL_CLI_RPC_CALLER }
      )
    ).rejects.toMatchObject({
      code: 'run_required',
      message: expect.stringMatching(
        new RegExp(`You work Dispatch ${dispatchId}[\\s\\S]*${AUTHORITY}`)
      )
    })
    expect(db.getGate(gate.id)?.status).toBe('pending')
  })

  it('lists a resolved gate that has no resolver and one whose stamp is unreadable', async () => {
    const { db, ctx } = harness.setup()
    const task = db.createTask({ spec: 'already answered' })
    const legacy = db.createGate({ taskId: task.id, question: 'Older?' })
    db.db
      .prepare(
        `UPDATE decision_gates SET status = 'resolved', resolution = 'no', resolved_at = '2026-01-01 00:00:00', created_at = '2026-01-01 00:00:00' WHERE id = ?`
      )
      .run(legacy.id)
    const broken = db.createGate({ taskId: task.id, question: 'Broken stamp?' })
    db.db
      .prepare(
        `UPDATE decision_gates SET status = 'resolved', resolution = 'yes', resolved_by = 'not-json', created_at = '2026-01-02 00:00:00' WHERE id = ?`
      )
      .run(broken.id)

    const listed = await harness.call('orchestration.gateList', {}, ctx)

    expect(listed).toMatchObject({
      gates: [
        { id: legacy.id, status: 'resolved', resolution: 'no', resolved_by: null },
        { id: broken.id, status: 'resolved', resolution: 'yes', resolved_by: null }
      ]
    })
  })
})
