import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRootDispatch } from '../../../orchestration/db/root-dispatch-test-fixture'
import { questionAnswerWaitHandle } from '../../../orchestration/mailbox/questions/question-answer-delivery'
import { structuredMailboxCustody } from '../../../orchestration/mailbox/routing/structured-session-mail-target'
import {
  ADDRESS_X,
  ADDRESS_Y,
  createSessionCallerHarness,
  idOf,
  orchestrationRequest,
  resultOf,
  SESSION_X,
  SESSION_Y,
  type SessionCallerHarness
} from './session.test-fixture'

const hostRef = vi.hoisted((): { current: unknown } => ({ current: null }))
vi.mock(
  '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry',
  () => ({
    getStructuredAgentSessionHost: () => hostRef.current,
    onStructuredAgentSessionHostChanged: () => () => {}
  })
)

describe('answers after a chat completes its Dispatch', () => {
  let h: SessionCallerHarness
  let runId: string
  let dispatchId: string
  let taskId: string

  beforeEach(async () => {
    h = createSessionCallerHarness(hostRef, () => ({
      present: true,
      sessionIds: [SESSION_X, SESSION_Y]
    }))
    const created = await h.dispatch(
      orchestrationRequest(
        'orchestration.runCreate',
        { objective: 'Review a decision' },
        { sessionId: SESSION_X }
      )
    )
    runId = idOf(resultOf(created).run)
    taskId = h.db.createTask({ runId, spec: 'Check a decision' }).id
    dispatchId = createRootDispatch(h.db, taskId, ADDRESS_Y).id
  })

  afterEach(() => {
    h.close()
    vi.restoreAllMocks()
  })

  const finish = () =>
    h.db.settleWorkerReport({ taskId, dispatchId, outcome: 'succeeded', result: 'Done' })

  const reply = (id: string) =>
    h.dispatch(
      orchestrationRequest(
        'orchestration.reply',
        { from: ADDRESS_X, id, body: 'Continue.' },
        { sessionId: SESSION_X }
      )
    )

  it('delivers a late answer to the asking chat without reopening its completed Dispatch mailbox', async () => {
    const asked = await h.dispatch(
      orchestrationRequest(
        'orchestration.ask',
        { from: ADDRESS_Y, question: 'May I continue?', wait: false },
        { sessionId: SESSION_Y }
      )
    )
    const id = String(resultOf(asked).messageId)
    finish()
    resultOf(await reply(id))

    const answerId = h.db.getQuestion(id)?.answer_message_id
    const answer = answerId && h.db.getMessageById(answerId)
    expect(answer).toMatchObject({ to_handle: ADDRESS_Y, body: 'Continue.' })
    expect(structuredMailboxCustody(ADDRESS_Y, h.db)).toMatchObject({ sessionId: SESSION_Y })
    expect(structuredMailboxCustody(`dispatch:${dispatchId}`, h.db)).toBe('elsewhere')
  })

  it('answers only the resumed question after the asking chat takes another Dispatch', async () => {
    finish()
    const ask = (question: string) =>
      h.db.createQuestion({ runId, dispatchId, askerHandle: ADDRESS_Y, question }).question
    const resumedQuestion = ask('May I continue?')
    const other = ask('May I publish?')
    const followUp = h.db.createTask({ runId, spec: 'Follow up' })
    createRootDispatch(h.db, followUp.id, ADDRESS_Y)

    const resumed = h.dispatch(
      orchestrationRequest(
        'orchestration.ask',
        { from: ADDRESS_Y, resume: resumedQuestion.message_id, timeoutMs: 3000 },
        { sessionId: SESSION_Y }
      )
    )
    await vi.waitFor(() => {
      expect(
        h.runtime.hasMessageWaiterFor(questionAnswerWaitHandle(resumedQuestion), 'status')
      ).toBe(true)
    })
    expect(await reply(other.message_id)).toMatchObject({
      ok: false,
      error: { code: 'dispatch_inactive' }
    })
    expect(h.db.getQuestion(other.message_id)?.status).toBe('pending')
    resultOf(await reply(resumedQuestion.message_id))
    const answer = resultOf(await resumed)
    expect(answer).toMatchObject({ answer: 'Continue.', messageId: resumedQuestion.message_id })
    expect(h.db.getMessageById(String(answer.answerMessageId))).toMatchObject({
      to_handle: `dispatch:${dispatchId}`,
      read: 1,
      delivered_at: expect.any(String)
    })
  })
})
