import { afterEach, describe, expect, it, vi } from 'vitest'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'

describe('orchestration.inbox --terminal names the Run and Dispatch mailboxes holding the mail', () => {
  const harness = createOrchestrationRpcHarness()
  afterEach(() => {
    vi.restoreAllMocks()
    harness.cleanup()
  })

  it('points an empty worker read at its dispatch mailbox and a coordinator read at its run mailbox, and leaves an unknown handle bare', async () => {
    const { db, ctx, activeRunId } = harness.setup()
    const task = db.tasks.createTask({ spec: 'Do the work' })
    await harness.call('orchestration.dispatch', { task: task.id, to: 'term_worker' }, ctx)
    const dispatch = db.dispatchLookup.getActiveDispatchForIdentity('term_worker')
    expect(dispatch?.task_id).toBe(task.id)

    db.messages.insertMessage({
      from: 'term_helper',
      to: `dispatch:${dispatch?.id}`,
      subject: 'for worker'
    })
    db.messages.insertMessage({
      from: 'term_helper',
      to: `run:${activeRunId}`,
      subject: 'for coordinator'
    })

    await expect(
      harness.call('orchestration.inbox', { terminal: 'term_worker' }, ctx)
    ).resolves.toEqual({
      messages: [],
      count: 0,
      otherMailboxes: [`dispatch:${dispatch?.id}`]
    })
    await expect(
      harness.call('orchestration.inbox', { terminal: 'term_coord' }, ctx)
    ).resolves.toEqual({
      messages: [],
      count: 0,
      otherMailboxes: [`run:${activeRunId}`]
    })
    await expect(
      harness.call('orchestration.inbox', { terminal: 'term_coord', run: activeRunId }, ctx)
    ).resolves.toEqual({ messages: [], count: 0, otherMailboxes: [`run:${activeRunId}`] })
    const otherRun = db.runs.createRun({
      objective: 'Other',
      coordinatorHandle: 'term_other',
      coordinatorPaneKey: 'tab_other:cccccccc-cccc-4ccc-8ccc-cccccccccccc'
    })
    await expect(
      harness.call('orchestration.inbox', { terminal: 'term_coord', run: otherRun.id }, ctx)
    ).resolves.toEqual({ messages: [], count: 0 })
    await expect(
      harness.call('orchestration.inbox', { terminal: 'term_nobody' }, ctx)
    ).resolves.toEqual({ messages: [], count: 0 })
  })
})
