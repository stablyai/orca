import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'

it('keeps pipeline Run generations and unread mail fenced across an additive upgrade and reopen', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-pipeline-owner-'))
  const h = createOrchestrationRpcHarness()
  try {
    const { db, ctx } = h.setup(false, null, join(dir, 'orchestration.db'))
    const params = {
      objective: 'Pipeline fixture',
      coordinatorHandle: null,
      coordinatorPaneKey: null
    }
    const old = db.createRun(params)
    db.db.exec(
      'DROP TABLE pipeline_candidate_pins; DROP TABLE pipeline_run_authorities; PRAGMA user_version = 51'
    )
    const upgraded = h.reopenDatabase()
    expect(upgraded.db.pragma('user_version', { simple: true })).toBe(55)
    const oldOwner = upgraded.createRun(params)
    upgraded.db.prepare('INSERT INTO pipeline_run_authorities (run_id) VALUES (?)').run(oldOwner.id)
    upgraded.db.exec(
      'ALTER TABLE pipeline_run_authorities DROP COLUMN pipeline_run_id; PRAGMA user_version = 53'
    )
    const current = h.reopenDatabase()
    const system = current.createRun({
      ...params,
      owner: { kind: 'pipeline', pipelineRunId: 'pipeline-fixture' }
    })
    const address = `run:${system.id}`
    const msg = current.insertMessage({
      runId: system.id,
      to: address,
      from: 'fixture',
      type: 'status',
      subject: 'Synthetic stage status',
      body: ''
    })
    const reopened = h.reopenDatabase()
    const owner = reopened.db.prepare(
      'SELECT pipeline_run_id, invocation_id, dispatch_id FROM pipeline_run_authorities WHERE run_id = ?'
    )
    expect(owner.get(oldOwner.id)).toEqual({
      pipeline_run_id: null,
      invocation_id: null,
      dispatch_id: null
    })
    expect(owner.get(system.id)).toEqual({
      pipeline_run_id: 'pipeline-fixture',
      invocation_id: null,
      dispatch_id: null
    })
    const call = (name: string, input: Record<string, unknown>) => h.call(name, input, ctx)
    const use = (id: string) => call('orchestration.runUse', { id, from: 'term_coord' })
    await use(old.id)
    const ordinary = reopened.insertMessage({
      runId: old.id,
      to: `run:${old.id}`,
      from: 'fixture',
      type: 'status',
      subject: 'Ordinary Run mail',
      body: ''
    })
    for (const result of [
      () => use(system.id),
      () => use(oldOwner.id),
      () =>
        call('orchestration.runUse', { id: system.id, from: 'term_coord', takeoverLegacy: true }),
      () => call('orchestration.check', { run: system.id, terminal: 'term_coord' }),
      () => call('orchestration.check', { terminal: address }),
      () =>
        call('orchestration.taskCreate', {
          run: system.id,
          callerTerminalHandle: 'term_coord',
          spec: 'Fixture'
        })
    ]) {
      await expect(result()).rejects.toMatchObject({ code: 'consumer_fenced' })
    }
    expect(() =>
      reopened.takeRunDelivery({
        runId: system.id,
        consumerGeneration: 1,
        taker: { kind: 'shell' }
      })
    ).toThrow('coordinated by its pipeline')
    expect(() =>
      reopened.acknowledgeRunDelivery({
        runId: system.id,
        consumerGeneration: 1,
        deliveryId: 'delivery_fixture',
        taker: { kind: 'shell' }
      })
    ).toThrow('coordinated by its pipeline')
    expect(await call('orchestration.inbox', { run: system.id })).toMatchObject({
      messages: [{ id: msg.id, read: 0 }]
    })
    expect(reopened.getRun(system.id)).toMatchObject({
      coordinator_handle: null,
      consumer_generation: 1
    })
    expect(reopened.hasOutstandingRunDelivery(system.id)).toBe(false)
    expect(await call('orchestration.check', { terminal: 'term_coord' })).toMatchObject({
      runId: old.id,
      messages: [{ id: ordinary.id }]
    })
    expect(reopened.getMessageById(ordinary.id)?.read).toBe(1)
    const claim = (id: string, pipelineRunId: string) =>
      reopened.createStartingWorkerDispatch({
        taskSpec: 'Fixture',
        taskRunId: id,
        startOptions: {},
        creator: { kind: 'system' },
        maxDepth: 2,
        pipelineAuthority: {
          pipelineRunId,
          invocationId: 'fixture-invocation',
          completionMode: 'report'
        }
      })
    expect(() => claim(system.id, 'different-pipeline')).toThrow('pipeline_dispatch_conflict')
    expect(() => claim(oldOwner.id, 'pipeline-fixture')).toThrow('pipeline_dispatch_conflict')
    expect(reopened.db.prepare('SELECT id FROM tasks WHERE run_id = ?').all(system.id)).toEqual([])
    const { dispatch } = claim(system.id, 'pipeline-fixture')
    expect(owner.get(system.id)).toEqual({
      pipeline_run_id: 'pipeline-fixture',
      invocation_id: 'fixture-invocation',
      dispatch_id: dispatch.id
    })
  } finally {
    h.cleanup()
    rmSync(dir, { recursive: true, force: true })
  }
})

it.each(['messages', 'tasks', 'all'])(
  'refuses mixed %s reset before native or runtime effects',
  async (scope) => {
    const h = createOrchestrationRpcHarness()
    try {
      const { db, runtime, ctx, activeRunId } = h.setup()
      const stopRelay = vi.spyOn(runtime, 'stopOrchestrationFederationRelay')
      const withdrawMail = vi.spyOn(runtime, 'withdrawStaleChatMail')
      const legacy = db.insertMessage({
        from: 'term_coord',
        to: 'term_coord',
        subject: 'Ordinary fixture'
      })
      const task = db.createTask({ spec: 'Ordinary fixture' })
      const protectedRun = db.createRun({
        owner: { kind: 'pipeline', pipelineRunId: 'pipeline-fixture' },
        objective: 'Owned fixture',
        coordinatorHandle: null,
        coordinatorPaneKey: null
      })
      const protectedMessage = db.insertMessage({
        runId: protectedRun.id,
        from: 'fixture',
        to: `run:${protectedRun.id}`,
        subject: 'Owned fixture'
      })
      const { dispatch } = db.createStartingWorkerDispatch({
        taskSpec: 'Protected worker',
        taskRunId: protectedRun.id,
        startOptions: {},
        creator: { kind: 'system' },
        maxDepth: 2,
        pipelineAuthority: {
          pipelineRunId: 'pipeline-fixture',
          invocationId: 'fixture-attempt',
          completionMode: 'response'
        }
      })
      await expect(h.call('orchestration.reset', { [scope]: true }, ctx)).rejects.toMatchObject({
        code: 'consumer_fenced',
        data: { effectsApplied: false }
      })
      expect(stopRelay).not.toHaveBeenCalled()
      expect(withdrawMail).not.toHaveBeenCalled()
      expect(db.getMessageById(legacy.id)?.read).toBe(0)
      expect(db.getMessageById(protectedMessage.id)?.read).toBe(0)
      expect(db.getDispatchContextById(dispatch.id)?.status).toBe('pending')
      expect(db.getTask(task.id)).toBeDefined()
      expect(db.getRun(activeRunId!)).toBeDefined()
    } finally {
      h.cleanup()
    }
  }
)

it('keeps ordinary resets available on unmarked records', async () => {
  const h = createOrchestrationRpcHarness()
  try {
    const { db, ctx, activeRunId } = h.setup()
    const msg = db.insertMessage({
      from: 'term_coord',
      to: 'term_coord',
      subject: 'Ordinary fixture'
    })
    const task = db.createTask({ spec: 'Ordinary fixture' })
    await h.call('orchestration.reset', { messages: true }, ctx)
    expect(db.getMessageById(msg.id)).toBeUndefined()
    expect(db.getTask(task.id)).toBeDefined()
    await h.call('orchestration.reset', { tasks: true }, ctx)
    expect(db.getTask(task.id)).toBeUndefined()
    expect(db.getRun(activeRunId!)).toBeDefined()
    await h.call('orchestration.reset', { all: true }, ctx)
    expect(db.getRun(activeRunId!)).toBeUndefined()
  } finally {
    h.cleanup()
  }
})
