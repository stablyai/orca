import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RpcContext } from '../../../core'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'

describe('orchestration topic policy RPC', () => {
  const h = createOrchestrationRpcHarness()
  let db: OrchestrationDb
  let runtime: OrcaRuntimeService
  let ctx: RpcContext
  let activeRunId: string | undefined

  function setup(): void {
    ;({ db, runtime, ctx, activeRunId } = h.setup())
  }

  afterEach(() => {
    h.cleanup()
  })

  async function call(name: string, params: Record<string, unknown>) {
    return h.call(name, params, ctx)
  }

  it('sets and reads one task topic policy in the coordinator Run', async () => {
    setup()
    const task = db.createTask({ runId: activeRunId, spec: 'topic worker' })

    const empty = await call('orchestration.topicShow', {
      task: task.id,
      callerTerminalHandle: 'term_coord'
    })
    expect(empty).toEqual({
      policy: {
        taskId: task.id,
        runId: activeRunId,
        publishes: [],
        subscribes: []
      }
    })

    const set = await call('orchestration.topicSet', {
      task: task.id,
      publishes: '["findings"]',
      subscribes: '["review","findings"]',
      callerTerminalHandle: 'term_coord'
    })

    expect(set).toEqual({
      policy: {
        taskId: task.id,
        runId: activeRunId,
        publishes: ['findings'],
        subscribes: ['review', 'findings']
      }
    })

    const shown = await call('orchestration.topicShow', {
      task: task.id,
      callerTerminalHandle: 'term_coord'
    })

    expect(shown).toEqual({
      policy: {
        taskId: task.id,
        runId: activeRunId,
        publishes: ['findings'],
        subscribes: ['review', 'findings']
      }
    })
  })

  it('rejects malformed topics at the RPC boundary without changing policy state', async () => {
    setup()
    const task = db.createTask({ runId: activeRunId, spec: 'topic worker' })

    await expect(
      call('orchestration.topicSet', {
        task: task.id,
        publishes: '["BadCase"]',
        subscribes: '[]',
        callerTerminalHandle: 'term_coord'
      })
    ).rejects.toMatchObject({ code: 'invalid_argument' })

    expect(db.getTaskTopicPolicy(task.id)).toBeUndefined()
  })

  it('hides tasks outside the resolved Run and fences non-coordinator mutations', async () => {
    setup()
    const otherPane = 'tab_other:bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
    vi.mocked(runtime.getTerminalPaneKey).mockImplementation((handle) => {
      if (handle === 'term_coord') {
        return h.coordinatorPaneKey
      }
      if (handle === 'term_other_coord') {
        return otherPane
      }
      return null
    })
    const otherRun = db.createRun({
      objective: 'Other Run',
      coordinatorHandle: 'term_other_coord',
      coordinatorPaneKey: otherPane
    })
    const otherTask = db.createTask({ runId: otherRun.id, spec: 'other run task' })
    db.setTaskTopicPolicy({
      taskId: otherTask.id,
      runId: otherRun.id,
      publishes: ['other'],
      subscribes: []
    })

    await expect(
      call('orchestration.topicSet', {
        task: otherTask.id,
        publishes: '["findings"]',
        subscribes: '[]',
        callerTerminalHandle: 'term_coord'
      })
    ).rejects.toMatchObject({ code: 'task_not_found' })

    await expect(
      call('orchestration.topicShow', {
        task: otherTask.id,
        callerTerminalHandle: 'term_coord'
      })
    ).rejects.toMatchObject({ code: 'task_not_found' })

    // Explicit --run allows read-only inspection (matching taskList), while topicSet stays fenced.
    const inspected = await call('orchestration.topicShow', {
      task: otherTask.id,
      run: otherRun.id
    })
    expect(inspected).toEqual({
      policy: {
        taskId: otherTask.id,
        runId: otherRun.id,
        publishes: ['other'],
        subscribes: []
      }
    })

    await expect(
      call('orchestration.topicSet', {
        task: otherTask.id,
        run: otherRun.id,
        publishes: '["hijack"]',
        subscribes: '[]',
        callerTerminalHandle: 'term_coord'
      })
    ).rejects.toThrow()
    expect(db.getTaskTopicPolicy(otherTask.id)?.publishes).toEqual(['other'])
  })
})
