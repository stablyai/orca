import { afterEach, describe, expect, it } from 'vitest'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { createRootDispatch } from '../../../../orchestration/db/root-dispatch-test-fixture'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'

describe('orchestration.send to a Dispatch with a pending ask', () => {
  const h = createOrchestrationRpcHarness()
  afterEach(() => h.cleanup())

  function askQuestion(db: OrchestrationDb, runId: string, dispatchId: string): string {
    return db.createQuestion({ runId, dispatchId, askerHandle: 'term_worker', question: 'Go?' })
      .message.id
  }

  it('delivers the mail and names every pending question it does not answer', async () => {
    const { db, ctx, activeRunId } = h.setup()
    const runId = activeRunId!
    const dispatch = createRootDispatch(db, db.createTask({ spec: 'work' }).id, 'term_worker')
    const answered = askQuestion(db, runId, dispatch.id)
    db.answerQuestion({
      messageId: answered,
      runId,
      consumerGeneration: db.getRun(runId)!.consumer_generation,
      body: 'yes'
    })
    const first = askQuestion(db, runId, dispatch.id)
    const second = askQuestion(db, runId, dispatch.id)

    const result = await h.call(
      'orchestration.send',
      { from: 'term_coord', to: `dispatch:${dispatch.id}`, subject: 'Answer', body: 'Yes' },
      ctx
    )

    expect(result).toMatchObject({
      message: { to_handle: `dispatch:${dispatch.id}`, type: 'status' },
      warnings: [first, second].map((id) => ({
        code: 'pending_ask',
        recipient: `dispatch:${dispatch.id}`,
        message: `Dispatch ${dispatch.id} still has question ${id} open; this message does not answer it. Its coordinator or creator Dispatch can answer it with orchestration reply --id ${id} --body <text>.`
      }))
    })
    expect(db.getQuestion(first)?.status).toBe('pending')
  })

  it('does not tell a helper reporting to its creator to answer the creator', async () => {
    const { db, ctx, activeRunId } = h.setup()
    const creator = createRootDispatch(db, db.createTask({ spec: 'work' }).id, 'term_worker')
    db.createDispatchContext({
      taskId: db.createTask({ spec: 'help' }).id,
      assigneeHandle: 'term_helper',
      creator: { kind: 'terminal', handle: 'term_worker' },
      maxDepth: Number.MAX_SAFE_INTEGER
    })
    askQuestion(db, activeRunId!, creator.id)

    const result = await h.call(
      'orchestration.send',
      { from: 'term_helper', type: 'escalation', subject: 'Stuck', body: 'halfway' },
      ctx
    )

    expect(result).toMatchObject({ message: { to_handle: `dispatch:${creator.id}` } })
    expect(result).not.toHaveProperty('warnings')
  })
})
