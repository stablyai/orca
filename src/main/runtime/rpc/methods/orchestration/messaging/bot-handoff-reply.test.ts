import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { setStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { testOrcaSessionId } from '../../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { formatMessageBanner } from '../../../../orchestration/mailbox/formatting/message-formatting'
import { mailTakerKey, sessionMailTaker } from '../../../../orchestration/db/messages/mail-taker'
import { reconcileQuestions } from '../../../../orchestration/mailbox/questions/question-reconcile'
import { botRequestAnswerRef } from '../../../../../bots/requests/bot-request-view'
import { botQuestionNotices } from './bot-question-notices'
import { botChat, receiveBotHomeMail } from '../federation/sending-bot-turn.test-fixture'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'
import {
  askedBy,
  DOCS_CHAT,
  DOCS_REQUEST,
  DOCS_THREAD,
  journals,
  message,
  RANGER_THREAD,
  setupBotMail
} from './bot-recipient.test-fixture'
import { sessionAddress } from './bot-request-conversation'
import { botRequestRecord } from './bot-request-record'

vi.mock(
  '../../../../../bots/bot-session-tabs',
  async () => (await import('./bot-recipient.test-fixture')).botSessionTabsMock
)
vi.mock(
  '../../../../../bots/bot-chat-session',
  async () => (await import('./bot-recipient.test-fixture')).botChatSessionMock
)
vi.mock(
  '../../../../../bots/bot-chat-mail-hold',
  async () => (await import('./bot-recipient.test-fixture')).botChatMailHoldMock
)
vi.mock(
  '../../../../../bots/bot-chat-status-line',
  async () => (await import('./bot-recipient.test-fixture')).botChatStatusLineMock
)

const harness = createOrchestrationRpcHarness()
let mail: ReturnType<typeof setupBotMail>

beforeEach(() => {
  mail = setupBotMail(harness)
  receiveBotHomeMail(mail.runtime, botChat('Docs', DOCS_CHAT), {
    others: [DOCS_THREAD, DOCS_REQUEST, RANGER_THREAD].map((id) => botChat('Chat', id).record)
  })
  vi.mocked(mail.runtime.bots.list).mockReturnValue(mail.bots)
})

afterEach(() => {
  setStructuredAgentSessionHost(null)
  vi.restoreAllMocks()
  harness.cleanup()
})

async function takeQuestion(asker: string) {
  journals[asker] = [message('ask', askedBy('U_DANA', 'Dana', 'owner'))]
  const question = await mail.sent(asker, { to: 'bot:Docs', type: 'question', body: 'Review?' })
  const questionId: string = question.message.id
  mail.db.markAsRead([questionId], sessionMailTaker(DOCS_CHAT))
  journals[DOCS_CHAT] = [
    message('take', {
      from: {
        kind: 'agent',
        senders: [],
        orchestration: {
          message: 'mail-notice',
          mailbox: sessionAddress(DOCS_CHAT),
          dispatchId: null,
          messages: [{ messageId: questionId, runId: null, from: sessionAddress(asker) }]
        }
      }
    })
  ]
  return questionId
}

it.each([
  { target: 'named chat', asker: RANGER_THREAD, answer: 'never' },
  { target: 'new chat', asker: RANGER_THREAD, answer: 'before handoff' },
  { target: 'asker', asker: DOCS_THREAD, answer: 'never' },
  { target: 'Run', asker: RANGER_THREAD, answer: 'after handoff' }
])('replies to the handoff sender when sent to $target', async ({ target, asker, answer }) => {
  const questionId = await takeQuestion(asker)
  const answerQuestion = () => mail.reply(DOCS_CHAT, { id: questionId, body: 'Reviewed' })
  if (answer === 'before handoff') {
    await answerQuestion()
  }
  const run =
    target === 'Run'
      ? mail.db.createRun({
          objective: 'Docs',
          coordinatorHandle: null,
          coordinatorPaneKey: null,
          coordinatorOrcaSessionId: testOrcaSessionId(DOCS_THREAD)
        })
      : null
  const receiver = target === 'new chat' ? DOCS_REQUEST : DOCS_THREAD
  const sent = await mail.sent(DOCS_CHAT, {
    ...(run
      ? { to: `run:${run.id}` }
      : { to: 'bot:Docs', chat: target === 'new chat' ? 'new' : receiver }),
    type: 'handoff',
    body: 'Update the guide'
  })
  const handoff = mail.db.getMessageById(sent.message.id)!
  expect(handoff.to_handle).toBe(run ? `run:${run.id}` : sessionAddress(receiver))
  const record = botRequestRecord(mail.db, handoff.id)!
  expect(record.answersRequest).toBe(questionId)
  expect(botRequestAnswerRef(record)).toBe('slack:T1:C1:1712.1')
  const banner = formatMessageBanner(handoff, { peerMail: mail.db })
  const ids = [...banner.matchAll(/orchestration reply --id (\w+)/g)].map((match) => match[1])
  expect(ids).toEqual([handoff.id, handoff.id])
  expect(handoff.payload).toContain("Docs's conversation")
  expect(handoff.payload).not.toMatch(/orca slack post|ifThePostIsRefused/)
  expect(sent.next).toContain('answers you by mail')
  if (answer === 'after handoff') {
    await answerQuestion()
  }
  vi.mocked(mail.runtime.notifyMessageArrived).mockClear()
  await mail.reply(receiver, { id: ids[0], body: 'Updated' })
  const [reply] = mail.db.getAllMessagesForHandle(sessionAddress(DOCS_CHAT))
  expect(reply).toMatchObject({ body: 'Updated', reply_to: handoff.id })
  expect(reply?.payload).toContain('orchestration reply --id <original-question-id>')
  expect(reply?.payload).not.toContain(questionId)
  expect(mail.runtime.notifyMessageArrived).toHaveBeenCalledExactlyOnceWith(
    sessionAddress(DOCS_CHAT),
    reply!.type
  )
  const inbox = mail.db.getAllMessagesForHandle(sessionAddress(asker))
  expect(inbox.map((m) => m.body)).toEqual(
    asker === receiver ? ['Update the guide'] : answer === 'never' ? [] : ['Reviewed']
  )
  expect(mail.db.getBotRequestOutcome(questionId)).toBe(answer === 'never' ? null : 'answered')
})

it.each(['answered', 'unanswered'])(
  'holds the question until Home reads the result and ends %s',
  async (outcome) => {
    const questionId = await takeQuestion(RANGER_THREAD)
    const sent = await mail.sent(DOCS_CHAT, {
      to: 'bot:Docs',
      chat: DOCS_THREAD,
      type: 'handoff',
      body: 'Review'
    })
    await mail.reply(DOCS_THREAD, { id: sent.message.id, body: 'Approved' })
    const home = sessionMailTaker(DOCS_CHAT)
    const taker = mailTakerKey(home)
    const notices = await botQuestionNotices(mail.runtime, taker, [questionId])
    const settle = () =>
      reconcileQuestions(
        mail.db,
        {
          running: () => false,
          mailboxes: (party) => (party === taker ? [sessionAddress(DOCS_CHAT)] : []),
          handingOver: () => false,
          dispatchParty: () => null,
          botDeleted: () => false
        },
        notices,
        taker
      )
    const inbox = () => mail.db.getAllMessagesForHandle(sessionAddress(RANGER_THREAD))
    settle()
    expect(inbox()).toEqual([])
    expect(mail.db.getBotRequestOutcome(questionId)).toBeNull()

    const [result] = mail.db.getAllMessagesForHandle(sessionAddress(DOCS_CHAT))
    mail.db.markAsRead([result!.id], home)
    if (outcome === 'answered') {
      await mail.reply(DOCS_CHAT, { id: questionId, body: 'Approved' })
    }
    settle()
    expect(mail.db.getBotRequestOutcome(questionId)).toBe(outcome)
    expect(inbox()).toHaveLength(1)
    expect(inbox()[0]?.body).toContain(outcome === 'answered' ? 'Approved' : "couldn't take it")
  }
)

it('keeps thread posting for a cross-bot Slack handoff', async () => {
  journals[RANGER_THREAD] = [message('ask', askedBy('U_DANA', 'Dana', 'owner'))]
  const sent = await mail.sent(RANGER_THREAD, { to: 'bot:Docs', type: 'handoff', body: 'Review' })
  const handoff = mail.db.getMessageById(sent.message.id)!
  expect(handoff.payload).toContain('orca slack post slack:T1:C1:1712.1')
  expect(handoff.payload).toContain(`orchestration reply --id ${handoff.id}`)
})
