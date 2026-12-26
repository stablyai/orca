import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { structuredMailMessage } from '../../../../orchestration/mailbox/structured-mail/structured-mail-source'
import { structuredMailWasDeliveredWhole } from '../../../../orchestration/mailbox/structured-mail/structured-mail-whole'
import { BotItemsStore } from '../../../../../bots/items/bot-items-store'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'
import type { RpcContext } from '../../../core'
import { BOT_REQUEST_OUTCOME_METHOD } from '../../bots-request-outcome'
import type * as RecipientRouting from './recipient-routing'
import {
  DOCS_CHAT,
  journals,
  message,
  dispatchWorker,
  WORKER,
  cards,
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

describe('bot mail delivery and status notes', () => {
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

  it('keeps a worker report to its own bot-coordinated run ordinary', async () => {
    const dispatch = dispatchWorker(mail.db)
    const payload = '{"callerPayload":{"batch":1}}'
    const report = await mail.sent(WORKER, {
      to: `run:${dispatch.run_id}`,
      type: 'status',
      payload
    })
    expect(report.recorded.dispatchId).toBe(dispatch.id)
    expect(messageCount()).toEqual({ n: 0 })
    const question = await mail.sent(WORKER, {
      to: `run:${dispatch.run_id}`,
      type: 'question',
      payload
    })
    expect(mail.db.inbox.getMessageById(question.message.id)?.payload).toBe(payload)
  })

  it('keeps a status with caller data on the sending bot item', async () => {
    const item = addItem('progress')
    await mail.sent(RANGER_THREAD, { to: 'bot:Docs', type: 'status', payload: '{"batch":1}' })
    expect(comments(item.uid)).toHaveLength(1)
    expect(messageCount()).toEqual({ n: 0 })
  })

  it('deduplicates retries within a turn without losing distinct caller data', async () => {
    journals[RANGER_THREAD] = [message('turn')]
    const send = (payload?: string) =>
      mail.sent(RANGER_THREAD, { to: 'bot:Docs', type: 'handoff', body: 'same', payload })
    const first = await send('{"meta":{"batch":1,"ids":[1,2]}}')
    expect((await send('{"meta":{"batch":1,"ids":[1,2]}}')).message.id).toBe(first.message.id)
    const again = await send('{"meta":{"ids":[1,2],"batch":1}}')
    expect(again.duplicate).toBe(true)
    expect(again.message.id).toBe(first.message.id)
    const next = await send('{"meta":{"batch":2,"ids":[1,2]}}')
    expect(next.message.id).not.toBe(first.message.id)
    expect(JSON.parse(next.message.payload).callerPayload).toEqual({
      meta: { batch: 2, ids: [1, 2] }
    })
    const saved = mail.db.inbox.getMessageById(next.message.id)!
    const { body } = structuredMailMessage({
      db: mail.db,
      mailboxHandle: saved.to_handle,
      dispatchId: null,
      message: saved,
      cliCommand: 'orca',
      senderSnapshot: (sender) => ({ name: sender.address, agent: null }),
      followUp: undefined
    })
    expect(JSON.stringify(body)).toContain('botRequest')
    expect(JSON.stringify(body)).not.toContain('callerPayload')
    expect(
      structuredMailWasDeliveredWhole(
        {
          message_id: saved.id,
          mailbox_handle: saved.to_handle,
          session_id: DOCS_CHAT,
          operation_id: 'send',
          minted_at_ms: 1
        },
        saved,
        { epoch: '1', state: { kind: 'accepted' }, body, withdrawal: 'unknown' }
      )
    ).toBe(true)
    expect(JSON.stringify(cards)).not.toContain('callerPayload')
    const reversed = await send('{"meta":{"batch":2,"ids":[2,1]}}')
    expect(reversed.message.id).not.toBe(next.message.id)
    expect(messageCount()).toEqual({ n: 3 })
    const legacy = await send()
    expect(JSON.parse(legacy.message.payload)).not.toHaveProperty('callerPayload')
    expect((await send()).message.id).toBe(legacy.message.id)
    expect((await send('{}')).message.id).not.toBe(legacy.message.id)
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
