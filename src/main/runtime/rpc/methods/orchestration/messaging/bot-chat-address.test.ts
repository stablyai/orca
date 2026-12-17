import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'
import type * as RecipientRouting from './recipient-routing'
import { botChatTakingMailRecordId } from './bot-chat-address'
import { RANGER_THREAD, setupBotMail } from './bot-recipient.test-fixture'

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
it('normalizes a /clear successor before resolving its attachment chat', () => {
  const root = '44444444-4444-4444-8444-444444444444'
  const successor = '55555555-5555-4555-8555-555555555555'
  expect(
    botChatTakingMailRecordId(`orca_session_id:${successor}`, {
      listRecords: () => [],
      latestClearedFrom: (id) => (id === successor ? root : null)
    })
  ).toBe(root)
})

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
