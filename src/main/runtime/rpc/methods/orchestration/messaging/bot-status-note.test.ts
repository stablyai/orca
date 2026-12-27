import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mailPayloadDisplayText } from '#shared/agent-session/view/messages/mail-payload-display-text'
import { BotItemsStore } from '../../../../../bots/items/bot-items-store'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'
import type { RpcContext } from '../../../core'
import { BOT_REQUEST_OUTCOME_METHOD } from '../../bots/requests/request-outcome'
import type * as RecipientRouting from './recipient-routing'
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

  const toOtherBot = 'can be sent with `--to bot:Ranger --item <n>`'
  const onItsItem = "goes on its item: `orca bot item comment <n> --text '...'`"
  const fromHome = { to: 'bot:Ranger' }
  const fromSide = { to: 'bot:Ranger', chat: RANGER_CHAT }
  const third = `orca_session_id:${RANGER_THIRD_CHAT}`

  it.each([
    ['Home asks another bot', RANGER_THREAD, 'bot:Docs', DOCS_CHAT, fromHome, toOtherBot, true],
    [
      'Home asks a side chat',
      RANGER_THREAD,
      RANGER_CHAT_ADDRESS,
      RANGER_CHAT,
      fromHome,
      onItsItem,
      true
    ],
    // `--item` can't go with `--chat`, so this status never names one.
    ['a side chat asks another', RANGER_CHAT, third, RANGER_THIRD_CHAT, fromSide, onItsItem, false]
  ])(
    'once a question with no item is answered, says how to record other news: %s',
    async (_who, asker, to, answerer, target, hint, takesItem) => {
      const { uid } = addItem('Fix the install docs')
      const status = { ...target, type: 'status', subject: 'Windows build is green' }
      const probe = takesItem ? { ...status, item: '1' } : status
      const refusal = (params: Record<string, unknown>) =>
        mail.send(answerer, params).then(
          () => 'recorded',
          (error: Error) => error.message
        )
      const asked = await mail.sent(asker, { to, type: 'question', body: 'Ready?' })

      expect(await refusal(probe)).toContain(asked.message.id)
      expect(await refusal(probe)).not.toContain(hint)
      await mail.reply(answerer, { id: asked.message.id, body: 'yes' })
      if (takesItem) {
        await mail.send(answerer, probe)
      }
      expect(comments(uid)).toHaveLength(takesItem ? 1 : 0)
      expect(await refusal(status)).toContain(hint)

      const handoff = await mail.sent(asker, { to, type: 'handoff', body: 'Ship it' })
      await mail.reply(answerer, { id: handoff.message.id, body: 'on it' })
      expect(await refusal(probe)).toContain(handoff.message.id)
      expect(await refusal(probe)).not.toContain(hint)
    }
  )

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
