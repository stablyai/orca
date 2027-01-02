import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mailPayloadDisplayText } from '#shared/agent-session/view/messages/mail-payload-display-text'
import { publishSystemResume } from '../../../../../power/system-power-lifecycle'
import { startReplyDeadlines } from '../../../../orchestration/mailbox/notifications/reply-deadlines'
import { BotItemsStore } from '../../../../../bots/items/bot-items-store'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'
import type { RpcContext } from '../../../core'
import { BOT_REQUEST_OUTCOME_METHOD } from '../../bots/requests/request-outcome'
import type * as RecipientRouting from './recipient-routing'
import {
  caller,
  DOCS_CHAT,
  dispatchWorker,
  memoryBotItemsRemote,
  RANGER_CHAT,
  RANGER_THREAD,
  sessionsOf,
  setupBotMail,
  withChat,
  WORKER
} from './bot-recipient.test-fixture'

vi.mock(
  '../../../../../bots/chats/bot-session-tabs',
  async () => (await import('./bot-recipient.test-fixture')).botSessionTabsMock
)
vi.mock(
  '../../../../../bots/hosts/bot-structured-host',
  async () => (await import('./bot-recipient.test-fixture')).botChatSessionMock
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
const RANGER_THIRD_CHAT = '66666666-6666-4666-8666-666666666666'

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
    vi.spyOn(mail.runtime.parts.bots.botItems, 'store').mockReturnValue(memoryBotItemsRemote(items))
    vi.spyOn(mail.runtime.parts.bots.botItems, 'chatRootOf').mockImplementation((id) => id)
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

  it('a question of a moved bot’s worker is about the item its bot knew by that number', async () => {
    const there = BotItemsStore.open(':memory:')
    const working = { status: 'working' as const, links: [] }
    const source = { kind: 'chat', title: null } as const
    try {
      const first = there.add(
        { ownerBotId: 'ranger', chatId: RANGER_CHAT, source, title: 'Mine', ...working },
        RANGER
      )
      items.add(
        { ownerBotId: 'docs', chatId: DOCS_CHAT, source, title: 'Another', ...working },
        { kind: 'bot', botId: 'docs', chatId: DOCS_CHAT }
      )
      const moved = there.readMovingItems('ranger', [])
      items.writeMovedItems({ moveId: 'move-1', botId: 'ranger' }, moved, {})
      dispatchWorker(mail.db, 'thread')
      // The item's chat, not the one that started the worker.
      mail.bots[0]!.chatSessionId = RANGER_CHAT
      withChat.mockImplementation((_botId, _of, work) => work(RANGER_CHAT))
      const question = { to: 'bot:Ranger', type: 'question', item: '1', body: 'Ready?' }
      const asked = await mail.sent(WORKER, question)
      const request = mail.db.botRequests.getBotRequest(asked.message.id)!
      expect(JSON.parse(request.record).item).toBe(first.uid)
      await mail.send(WORKER, { ...question, to: 'bot:Docs', type: 'status' })
      expect(comments(first.uid)).toHaveLength(1)
    } finally {
      there.dispose()
    }
  })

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

  it('cancels an in-flight deadline only when the sender resolves, even after an acknowledgment', async () => {
    const { db, runtime } = mail
    const {
      message: { id }
    } = await mail.sent(RANGER_THREAD, {
      to: 'bot:Docs',
      type: 'handoff',
      body: 'Review the patch',
      remindAfterMs: 10_000,
      deadlineMs: 30_000
    })
    await mail.reply(DOCS_CHAT, { id, body: 'On it' })
    const resolve = (session: string) =>
      harness.call(
        'orchestration.resolve',
        { id, from: caller(session).address },
        {
          runtime,
          orchestrationCaller: caller(session)
        }
      )
    await expect(resolve(DOCS_CHAT)).rejects.toMatchObject({ code: 'forbidden' })

    const notices = () =>
      db.inbox
        .getUnreadMessages(RANGER_HOME_ADDRESS)
        .filter((message) => message.from_handle === 'orca:reply-deadlines')
    vi.useFakeTimers()
    const stop = startReplyDeadlines(runtime, db)
    try {
      // Sleep advances the wall clock without advancing the running timer.
      vi.setSystemTime(Date.now() + 10_000)
      publishSystemResume()
      await vi.advanceTimersByTimeAsync(1)
      expect(notices()).toMatchObject([{ body: expect.stringContaining(id) }])
      // Start the overdue check, then resolve while it is reading the host. The held reminder
      // must be withdrawn, and the older check must not post an overdue notice in its place.
      vi.advanceTimersByTime(20_000)
      await expect(resolve(RANGER_THREAD)).resolves.toEqual({ messageId: id, resolved: true })
      await vi.advanceTimersByTimeAsync(1)
      expect(notices()).toEqual([])
    } finally {
      stop()
      vi.useRealTimers()
    }
    await mail.reply(DOCS_CHAT, { id, body: 'Findings attached' })
    expect(outcomeOf(id)).toMatchObject({ outcome: 'answered', answer: 'Findings attached' })
  })

  it.each([
    ['another bot', 'bot:Docs', DOCS_CHAT],
    ['a side chat of the same bot', RANGER_CHAT_ADDRESS, RANGER_CHAT]
  ])(
    'an answered question with no item lets a status that names one through: asked of %s',
    async (_who, to, answerer) => {
      const { uid } = addItem('Fix the install docs')
      const status = { to: 'bot:Ranger', type: 'status', subject: 'Windows build is green' }
      const onItem = { ...status, item: '1' }
      const asked = await mail.sent(RANGER_THREAD, { to, type: 'question', body: 'Ready?' })

      await expect(mail.send(answerer, onItem)).rejects.toThrow(asked.message.id)
      await mail.reply(answerer, { id: asked.message.id, body: 'yes' })
      await mail.send(answerer, onItem)
      expect(comments(uid)).toHaveLength(1)
      await expect(mail.send(answerer, status)).rejects.toThrow(asked.message.id)

      const handoff = await mail.sent(RANGER_THREAD, { to, type: 'handoff', body: 'Ship it' })
      await mail.reply(answerer, { id: handoff.message.id, body: 'on it' })
      await expect(mail.send(answerer, onItem)).rejects.toThrow(handoff.message.id)
      expect(comments(uid)).toHaveLength(1)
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
    // Nor what Orca writes for itself; anything beside it, or a cut, and all is shown as it is.
    const raw = (payload: string) => `\`\`\`\n${payload}\n\`\`\``
    for (const orcas of [
      '{"aboutRequest":"msg_1"}',
      '{"botRequestNotice":"msg_1","aboutRequest":"msg_1"}',
      '{"requestId":"msg_1","botAnswer":{"shown":"chat"},"aboutRequest":"msg_1"}',
      '{"botItems":[{"uid":"i-1"}],"ownerSourced":true,"isFor":[]}',
      '{"sideChatHandover":"c-1","botId":"b-1","reason":"closed","runIds":["run_1"]}',
      '{"automationId":"a-1","runId":"r-1","notice":"quiet","turnItemId":"t-1","waitedMs":60000}'
    ]) {
      expect(mailPayloadDisplayText(orcas)).toBeNull()
      const cut = orcas.slice(0, -1)
      for (const theirs of [cut, `${cut}, "id":9007199254740993}`]) {
        expect(mailPayloadDisplayText(theirs)).toBe(raw(theirs))
      }
    }
    for (const theirs of [
      '{"requestId":"r-1"}',
      '{"automationId":"deploy","runId":"42","notice":"Quota used up"}',
      '["aboutRequest"]',
      '{"taskId":"t","workerSettings":{}}'
    ]) {
      expect(mailPayloadDisplayText(theirs)).toBe(raw(theirs))
    }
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
