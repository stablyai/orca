import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'
import type * as RecipientRouting from './recipient-routing'
import {
  DOCS_CHAT,
  DOCS_THREAD,
  RANGER_CHAT,
  RANGER_THREAD,
  serveLiveChats,
  setupBotMail
} from './bot-recipient.test-fixture'
import { setStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'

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
vi.mock('./recipient-routing', async (original) =>
  (await import('./bot-recipient.test-fixture')).recipientRoutingMock(
    await original<typeof RecipientRouting>()
  )
)

describe('orchestration.send --item to a terminal handle or session id', () => {
  const harness = createOrchestrationRpcHarness()
  let mail: ReturnType<typeof setupBotMail>

  beforeEach(() => {
    mail = setupBotMail(harness)
  })
  afterEach(() => {
    vi.restoreAllMocks()
    harness.cleanup()
  })

  it('refuses with the worker-start --terminal --item pointer and sends or starts nothing', async () => {
    const sessionRef = 'orca_session_id:550e8400-e29b-41d4-a716-446655440000'

    await expect(
      mail.send(RANGER_THREAD, { to: 'term_9f3c', item: '2', type: 'dispatch', body: 'Fix login' })
    ).rejects.toThrow(/orca orchestration worker-start --terminal term_9f3c --item 2 --spec/)
    await expect(
      mail.send(RANGER_THREAD, {
        to: 'terminal:term_9f3c',
        item: '2',
        type: 'dispatch',
        body: 'Fix login'
      })
    ).rejects.toThrow(/orca orchestration worker-start --terminal term_9f3c --item 2 --spec/)
    await expect(
      mail.send(RANGER_THREAD, { to: sessionRef, item: '2', type: 'dispatch', body: 'Fix login' })
    ).rejects.toThrow(
      new RegExp(`orca orchestration worker-start --terminal ${sessionRef} --item 2 --spec`)
    )

    expect(mail.db.db.prepare('SELECT COUNT(*) AS n FROM messages').get()).toEqual({ n: 0 })
    expect(mail.db.db.prepare('SELECT COUNT(*) AS n FROM dispatch_contexts').get()).toEqual({
      n: 0
    })
  })
})

describe('strict case requests', () => {
  const harness = createOrchestrationRpcHarness()
  afterEach(() => {
    setStructuredAgentSessionHost(null)
    vi.restoreAllMocks()
    harness.cleanup()
  })

  it('reuses the case route and returns the accepted receipt without a second assignment', async () => {
    const mail = setupBotMail(harness)
    serveLiveChats()
    mail.bots[0]!.chatSessionId = RANGER_CHAT
    mail.bots[1]!.chatSessionId = DOCS_THREAD
    mail.db.enableCaseMailStrict()
    mail.db.reserveCaseChat('case-pm', 'ranger', RANGER_THREAD)
    mail.db.reserveCaseChat('case-pm', 'docs', DOCS_CHAT)

    const send = (actionId: string) =>
      mail.sent(RANGER_THREAD, {
        to: 'bot:Docs',
        type: 'handoff',
        actionId,
        body: 'Synthetic review'
      })
    const first = await Promise.all([send('assignment'), send('assignment')])
    expect(first[0].message).toMatchObject({
      from_handle: `orca_session_id:${RANGER_THREAD}`,
      to_handle: `orca_session_id:${DOCS_CHAT}`
    })
    expect(first[1].message.id).toBe(first[0].message.id)
    expect(first.map((receipt) => Boolean(receipt.duplicate)).sort()).toEqual([false, true])
    const later = await send('second-action')
    expect(later.message.id).not.toBe(first[0].message.id)
    expect(later.message.to_handle).toBe(first[0].message.to_handle)
    expect(mail.db.getUnreadMessages(`orca_session_id:${DOCS_CHAT}`)).toHaveLength(2)
    expect(mail.db.getUnreadMessages(`orca_session_id:${DOCS_THREAD}`)).toHaveLength(0)
  })

  it('leaves Home empty whether a peer uses the bot alias or the exact chat', async () => {
    const mail = setupBotMail(harness)
    serveLiveChats()
    mail.bots[1]!.chatSessionId = DOCS_CHAT
    mail.db.enableCaseMailStrict()
    const params = { type: 'question', body: 'Synthetic question' }
    await expect(mail.send(RANGER_THREAD, { ...params, to: 'bot:Docs' })).rejects.toMatchObject({
      code: 'bot_home_mail_refused'
    })
    await expect(
      mail.send(RANGER_THREAD, { ...params, to: 'bot:Docs', chat: DOCS_CHAT })
    ).rejects.toMatchObject({ code: 'bot_home_mail_refused' })
    await expect(
      mail.send(RANGER_THREAD, { ...params, to: `orca_session_id:${DOCS_CHAT}` })
    ).rejects.toMatchObject({ code: 'bot_home_mail_refused' })
    expect(mail.db.getUnreadMessages(`orca_session_id:${DOCS_CHAT}`)).toHaveLength(0)
    expect(mail.runtime.notifyMessageArrived).not.toHaveBeenCalled()
  })
})
