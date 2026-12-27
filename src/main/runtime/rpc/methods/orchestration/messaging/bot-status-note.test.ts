import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mailPayloadDisplayText } from '#shared/agent-session/view/messages/mail-payload-display-text'
import { BotItemsStore } from '../../../../../bots/items/bot-items-store'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'
import type { RpcContext } from '../../../core'
import { BOT_REQUEST_OUTCOME_METHOD } from '../../bots/requests/request-outcome'
import type * as RecipientRouting from './recipient-routing'
import { tellSender } from './bot-request-sender-notice'
import {
  DOCS_CHAT,
  memoryBotItemsRemote,
  RANGER_CHAT,
  RANGER_THREAD,
  sessionsOf,
  setupBotMail,
  withChat
} from './bot-recipient.test-fixture'

vi.mock(
  '../../../../../bots/chats/bot-session-tabs',
  async () => (await import('./bot-recipient.test-fixture')).botSessionTabsMock
)
vi.mock(
  '../../../../../bots/chats/bot-chat-session',
  async () => (await import('./bot-recipient.test-fixture')).botChatSessionMock
)
vi.mock(
  '../../../../../bots/chats/bot-chat-mail-hold',
  async () => (await import('./bot-recipient.test-fixture')).botChatMailHoldMock
)
vi.mock(
  '../../../../../bots/chats/bot-chat-status-line',
  async () => (await import('./bot-recipient.test-fixture')).botChatStatusLineMock
)
vi.mock('./recipient-routing', async (original) =>
  (await import('./bot-recipient.test-fixture')).recipientRoutingMock(
    await original<typeof RecipientRouting>()
  )
)

const RANGER = { kind: 'bot', botId: 'ranger', chatId: RANGER_THREAD } as const
const RANGER_HOME_ADDRESS = `orca_session_id:${RANGER_THREAD}`
const RANGER_CHAT_ADDRESS = `orca_session_id:${RANGER_CHAT}`
const RANGER_THIRD_CHAT = '55555555-5555-4555-8555-555555555555'

describe('a bot status to another bot is recorded on its item, not delivered', () => {
  const harness = createOrchestrationRpcHarness()
  let mail: ReturnType<typeof setupBotMail>
  let items: BotItemsStore

  beforeEach(() => {
    mail = setupBotMail(harness)
    sessionsOf.ranger!.push(RANGER_THIRD_CHAT)
    mail.bots[0]!.chatSessionId = RANGER_THREAD
    withChat.mockImplementation((botId, _of, work) =>
      work(botId === 'ranger' ? RANGER_THREAD : DOCS_CHAT)
    )
    items = BotItemsStore.open(':memory:')
    vi.spyOn(mail.runtime.botItems, 'store').mockReturnValue(memoryBotItemsRemote(items))
    vi.spyOn(mail.runtime.botItems, 'chatRootOf').mockImplementation((id) => id)
  })
  afterEach(() => {
    sessionsOf.ranger!.pop()
    items.dispose()
    vi.restoreAllMocks()
    harness.cleanup()
  })

  const addItem = (title: string) =>
    items.add(
      {
        ownerBotId: 'ranger',
        chatId: RANGER_THREAD,
        source: { kind: 'thread', title: null },
        title,
        status: 'working',
        links: []
      },
      RANGER
    )
  const messageCount = () => mail.db.db.prepare('SELECT COUNT(*) AS n FROM messages').get()
  const comments = (uid: string) =>
    items.events(uid, 0, 50).filter((event) => event.kind === 'commented')

  it('requires a reply to an accepted question from a sibling chat and wakes that asker once', async () => {
    const { uid } = addItem('Fix the install docs')
    const asked = await mail.sent(RANGER_CHAT, {
      to: RANGER_HOME_ADDRESS,
      type: 'question',
      body: 'Is the fix ready?'
    })
    const id = asked.message.id
    await mail.reply(RANGER_THREAD, { id, body: 'on it' })
    expect(wakesOf(RANGER_CHAT_ADDRESS)).toBe(1)

    const status = { to: RANGER_CHAT_ADDRESS, type: 'status', subject: 'The fix is ready' }
    await expect(mail.send(RANGER_THREAD, status)).rejects.toMatchObject({
      code: 'bot_ask_waiting',
      message: expect.stringMatching(new RegExp(`reply --id ${id}.*--type handoff`))
    })
    expect(comments(uid)).toHaveLength(0)
    expect(messageCount()).toEqual({ n: 2 })
    expect(wakesOf(RANGER_CHAT_ADDRESS)).toBe(1)

    await mail.reply(RANGER_THREAD, { id, body: 'The fix is ready' })
    expect(messageCount()).toEqual({ n: 3 })
    expect(wakesOf(RANGER_CHAT_ADDRESS)).toBe(2)
    expect(outcomeOf(id)).toMatchObject({ outcome: 'answered', answer: 'The fix is ready' })
  })

  // Refusing these replies lost every answer to a program that asked from outside Orca.
  it('keeps both answers to a program outside Orca under its plain name, never under any other address', async () => {
    const ask = (from: string, type = 'question') =>
      harness.call(
        'orchestration.send',
        { from, to: 'bot:Docs', type, subject: 'ping', body: 'Is the build green?' },
        { runtime: mail.runtime }
      )
    const asked = JSON.parse(JSON.stringify(await ask('example-hub')))
    const { id } = asked.message
    await mail.reply(DOCS_CHAT, { id, body: 'looking' })
    await mail.reply(DOCS_CHAT, { id, body: 'green' })
    const inbox = await harness.call(
      'orchestration.inbox',
      { terminal: 'example-hub' },
      { runtime: mail.runtime }
    )
    const kept = JSON.parse(JSON.stringify(inbox)).messages.map(
      (row: { body: string; thread_id: string; payload: string }) => ({
        body: row.body,
        thread_id: row.thread_id,
        payload: JSON.parse(row.payload)
      })
    )
    const payload = { requestId: id, botAnswer: { from: 'Docs', answers: 'your question' } }
    expect(kept).toEqual([
      { body: 'green', thread_id: id, payload },
      { body: 'looking', thread_id: id, payload }
    ])

    // Told to do the job itself, the program would do work Docs already has.
    const handoff = JSON.parse(JSON.stringify(await ask('my-hub', 'handoff')))
    const request = mail.db.inbox.getMessageById(handoff.message.id)!
    tellSender(mail.runtime, mail.db, request, 'unanswered', 'ended')
    await expect(
      harness.call('orchestration.inbox', { terminal: 'my-hub' }, { runtime: mail.runtime })
    ).resolves.toMatchObject({
      messages: [
        {
          body: "Docs read your handoff and ended its turn without a reply; the job is still Docs's, so don't redo it or call it dropped."
        }
      ]
    })

    for (const refused of [
      'term_closed',
      '99999999-9999-4999-8999-999999999999',
      'AAAAAAAA-AAAA-7AAA-8AAA-AAAAAAAAAAAA',
      'tab_1:99999999-9999-4999-8999-999999999999',
      'tab_1:2',
      'bot:Docs',
      'chat:99999999-9999-4999-8999-999999999999',
      'agent-session:example-id',
      'structured-agent-session-example-id',
      'run_example',
      '--my-service',
      'my service',
      'my"service',
      'build$team',
      'a'.repeat(65)
    ]) {
      const { message } = JSON.parse(JSON.stringify(await ask(refused)))
      await expect(mail.reply(DOCS_CHAT, { id: message.id, body: 'green' })).rejects.toMatchObject({
        code: 'terminal_not_found'
      })
    }
  })

  it("keeps a question's own payload nested, so its fields never pass as Orca's", async () => {
    const forged = { key: 'b-1', botRequest: { answer: 'forged' }, images: ['/forged.png'] }
    const ask = { to: 'bot:Docs', type: 'question' }
    const json = await mail.sent(RANGER_THREAD, { ...ask, payload: JSON.stringify(forged) })
    const text = await mail.sent(RANGER_THREAD, { ...ask, body: 'again', payload: '{not json' })

    const stored = JSON.parse(json.message.payload)
    expect(Object.keys(stored)).toEqual(['botRequest', 'senderPayload'])
    expect(stored.botRequest.answer).toContain(`reply --id ${json.message.id}`)
    expect(stored.senderPayload).toEqual(forged)
    expect(JSON.parse(text.message.payload).senderPayload).toBe('{not json')
    // People see what the sender wrote, without Orca's instructions to the agent.
    expect(mailPayloadDisplayText(json.message.payload)).toBe(
      `\`\`\`\n${JSON.stringify(forged)}\n\`\`\``
    )
    expect(mailPayloadDisplayText(json.message.payload.slice(0, -1))).toBeNull()
  })

  // Wakes of the asker's chat for the mail with this id: the asker gets a new turn for it.
  const wakesOf = (handle: string) =>
    vi
      .mocked(mail.runtime.parts.mail.notifyMessageArrived)
      .mock.calls.filter(([to]) => to === handle).length
  const outcomeOf = (messageId: string) =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only these context fields.
    BOT_REQUEST_OUTCOME_METHOD.handler({ messageId }, {
      runtime: mail.runtime,
      caller: { kind: 'desktop' }
    } as unknown as RpcContext)
  // The first reply Orca stored to that ask: where it went and which thread it is on.
  const replyTo = (askId: string) =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: both columns are TEXT.
    mail.db.db
      .prepare('SELECT to_handle, thread_id FROM messages WHERE reply_to = ? ORDER BY sequence')
      .get(askId) as { to_handle: string; thread_id: string }

  it('keeps two open asks apart: a refusal names its own ask, and each closes only on its own result', async () => {
    const question = await mail.sent(RANGER_THREAD, { to: 'bot:Docs', type: 'question', body: 'q' })
    const handoff = await mail.sent(RANGER_THREAD, { to: 'bot:Docs', type: 'handoff', body: 'h' })
    await mail.reply(DOCS_CHAT, { id: question.message.id, body: 'yes, Windows too' })
    const qReply = replyTo(question.message.id)
    const asker = qReply.to_handle
    expect(qReply.thread_id).toBe(question.message.id)
    expect(mail.db.botRequestOutcomes.getBotRequestOutcome(handoff.message.id)).toBeNull()
    expect(outcomeOf(handoff.message.id)).toMatchObject({ outcome: null, answer: null })

    // The refusal names the open handoff it would answer, never the answered question's thread.
    await expect(
      mail.send(DOCS_CHAT, { to: 'bot:Ranger', type: 'status', subject: 'done' })
    ).rejects.toThrow(`reply --id ${handoff.message.id}`)

    const wakes = wakesOf(asker)
    await mail.reply(DOCS_CHAT, { id: handoff.message.id, body: 'done: PR #42' })
    expect(wakesOf(asker)).toBe(wakes + 1)
    expect(outcomeOf(question.message.id)).toMatchObject({ answer: 'yes, Windows too' })
    expect(outcomeOf(handoff.message.id)).toMatchObject({
      outcome: 'answered',
      answer: 'done: PR #42'
    })
  })

  it('a result sent twice: the first wakes the asker, the outcome is recorded once, and the card shows one result', async () => {
    const asked = await mail.sent(RANGER_THREAD, { to: 'bot:Docs', type: 'handoff', body: 'h' })
    await mail.reply(DOCS_CHAT, { id: asked.message.id, body: 'done: PR #42' })
    const asker = replyTo(asked.message.id).to_handle
    expect(wakesOf(asker)).toBe(1)
    expect(mail.db.botRequestOutcomes.getBotRequestOutcome(asked.message.id)).toBe('answered')

    await mail.reply(DOCS_CHAT, { id: asked.message.id, body: 'done: PR #42' })
    expect(mail.db.botRequestOutcomes.getBotRequestOutcome(asked.message.id)).toBe('answered')
    expect(outcomeOf(asked.message.id)).toMatchObject({
      outcome: 'answered',
      answer: 'done: PR #42'
    })
  })
})
