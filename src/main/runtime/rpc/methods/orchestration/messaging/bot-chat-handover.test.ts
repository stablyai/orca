import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseAgentSessionOperationTimestamp } from '#shared/agent-session/lifecycle/operations/agent-session-host-authority'
import { OWNER_ACTS_FOR } from '#shared/bots/access/bot-acts-for'
import { ORCHESTRATION_REPLAY_ONLY_CONTRACT_VERSION } from '#shared/orchestration/orchestration-runtime-capabilities'
import { BotItemError } from '../../../../../bots/items/bot-item-error'
import { BotItemsStore } from '../../../../../bots/items/bot-items-store'
import {
  botAnswerView,
  botRequestSentNext,
  botRequestView,
  type BotRequestRecord
} from '../../../../../bots/requests/bot-request-view'
import type { StructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { setStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { admitCommandReceiptMutation } from '../../../../../native-chat/agent-session-wire/operations/structured-agent-session-command-admission'
import { OrchestrationMutationExecutor } from '../../../orchestration/mutations/orchestration-mutation-executor'
import { botChat } from '../federation/sending-bot-turn.test-fixture'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'
import type * as RecipientRouting from './recipient-routing'
import {
  askedBy,
  caller,
  cards,
  closeBotSession,
  DOCS_CHAT,
  dispatchWorker,
  journals,
  memoryBotItemsRemote,
  message,
  RANGER_CHAT,
  RANGER_THREAD,
  sessionsOf,
  setupBotMail,
  startBotSession,
  withChat,
  WORKER
} from './bot-recipient.test-fixture'

const { sendToSessionMock, ensureHomeMock } = vi.hoisted(() => ({
  sendToSessionMock: vi.fn(),
  ensureHomeMock: vi.fn()
}))

vi.mock(
  '../../../../../bots/chats/bot-session-tabs',
  async () => (await import('./bot-recipient.test-fixture')).botSessionTabsMock
)
vi.mock('../../../../../bots/hosts/bot-structured-host', async () => {
  const fixture = await import('./bot-recipient.test-fixture')
  return {
    ...fixture.botChatSessionMock,
    requireStructuredHost: async () => {
      const base = await fixture.botChatSessionMock.requireStructuredHost()
      return {
        ...base,
        deps: {
          store: {
            selectWritableRecord: (sessionId: string) =>
              closedSessions.has(sessionId)
                ? { kind: 'missing' as const }
                : { kind: 'writable' as const, record: { lease: { runtimeFence: 1 } } }
          }
        }
      }
    }
  }
})
vi.mock('../../../../../bots/chats/bot-chat-session', async () => {
  const fixture = await import('./bot-recipient.test-fixture')
  return {
    ...fixture.botChatSessionMock,
    requireStructuredHost: async () => {
      const base = await fixture.botChatSessionMock.requireStructuredHost()
      return {
        ...base,
        deps: {
          store: {
            selectWritableRecord: (sessionId: string) =>
              closedSessions.has(sessionId)
                ? { kind: 'missing' as const }
                : { kind: 'writable' as const, record: { lease: { runtimeFence: 1 } } }
          }
        }
      }
    },
    runtimeBotChats: () => ({
      withChat,
      ensure: ensureHomeMock,
      sendToSession: sendToSessionMock
    })
  }
})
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

const RANGER_NEW_CHAT = '88888888-8888-4888-8888-888888888888'
const RANGER_CLOSED_CHAT = '99999999-9999-4999-8999-999999999999'
const RANGER_TEAMMATE_CHAT = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const UNKNOWN_CHAT = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const GROUP_MEMBER_CHAT = 'bot-group-member-11111111-1111-4111-8111-111111111111'
const RANGER_ACTOR = { kind: 'bot', botId: 'ranger', chatId: RANGER_THREAD } as const
const DOCS_ACTOR = { kind: 'bot', botId: 'docs', chatId: DOCS_CHAT } as const

const closedSessions = new Set<string>()

function installSessionRecords(records: Map<string, ReturnType<typeof botChat>['record']>): void {
  const host = {
    readStatusSummary: () => null,
    deps: {
      store: {
        getConversation: (id: string) => records.get(id) ?? null,
        listConversations: () => [...records.values()],
        isSessionTabRetired: (id: string) => closedSessions.has(id),
        isSessionInBackground: () => false,
        selectWritableRecord: (id: string) =>
          closedSessions.has(id) || !records.has(id)
            ? { kind: 'missing' as const }
            : { kind: 'writable' as const, record: { lease: { runtimeFence: 1 } } }
      }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test host supplies only store reads used by session lookup and handover checks.
  setStructuredAgentSessionHost(host as unknown as StructuredAgentSessionHost)
}

describe('same-bot one-way chat handover (orchestration.send --type handover)', () => {
  const harness = createOrchestrationRpcHarness()
  let mail: ReturnType<typeof setupBotMail>
  let items: BotItemsStore
  let sessionRecords: Map<string, ReturnType<typeof botChat>['record']>

  beforeEach(() => {
    closedSessions.clear()
    mail = setupBotMail(harness)
    mail.bots[0]!.chatSessionId = RANGER_THREAD
    mail.bots[0]!.folderWorkspaceId = 'folder-ranger'
    mail.bots[0]!.shares = [
      {
        kind: 'account',
        shareId: 'share-alice',
        accountId: 'acct-alice',
        name: 'Alice',
        email: 'alice@example.com',
        addedAt: 1,
        acceptedAt: 1,
        homeSessionId: RANGER_TEAMMATE_CHAT
      }
    ]
    mail.bots[1]!.chatSessionId = DOCS_CHAT
    mail.bots[1]!.folderWorkspaceId = 'folder-docs'
    sessionsOf.ranger = [RANGER_THREAD, RANGER_CHAT, RANGER_CLOSED_CHAT, RANGER_TEAMMATE_CHAT]
    sessionsOf.docs = [DOCS_CHAT]

    const makeBotRecord = (title: string, id: string, folderWorkspaceId: string) => {
      const base = botChat(title, id).record
      return {
        ...base,
        conversationName: title,
        location: {
          ...base.location,
          workspaceId: `folder:${folderWorkspaceId}`,
          workspaceKind: 'folder' as const
        }
      }
    }
    sessionRecords = new Map([
      [RANGER_THREAD, makeBotRecord('Letter Revisions', RANGER_THREAD, 'folder-ranger')],
      [RANGER_CHAT, makeBotRecord('Systems Architecture', RANGER_CHAT, 'folder-ranger')],
      [RANGER_CLOSED_CHAT, makeBotRecord('Archived Topic', RANGER_CLOSED_CHAT, 'folder-ranger')],
      [RANGER_TEAMMATE_CHAT, makeBotRecord('Alice Home', RANGER_TEAMMATE_CHAT, 'folder-ranger')],
      [DOCS_CHAT, makeBotRecord('Docs Home', DOCS_CHAT, 'folder-docs')],
      [WORKER, makeBotRecord('Worker Chat', WORKER, 'folder-ranger')]
    ])
    closedSessions.add(RANGER_CLOSED_CHAT)
    installSessionRecords(sessionRecords)

    // Record owner actsFor for Ranger's owner chats and Alice for Alice's chat.
    mail.db.botConversationActsFor.recordBotConversationActsFor(RANGER_THREAD, {
      actsFor: [...OWNER_ACTS_FOR]
    })
    mail.db.botConversationActsFor.recordBotConversationActsFor(RANGER_CHAT, {
      actsFor: [...OWNER_ACTS_FOR]
    })
    mail.db.botConversationActsFor.recordBotConversationActsFor(RANGER_TEAMMATE_CHAT, {
      actsFor: [
        {
          kind: 'person',
          source: 'orca',
          userId: 'acct-alice',
          name: 'Alice',
          workspaceId: null,
          role: 'member'
        }
      ]
    })
    journals[RANGER_THREAD] = [message('owner-turn-1', { typedBy: { by: 'host' } })]
    journals[RANGER_CHAT] = [message('owner-turn-2', { typedBy: { by: 'host' } })]

    items = BotItemsStore.open(':memory:')
    vi.spyOn(mail.runtime.parts.bots.botItems, 'store').mockReturnValue(memoryBotItemsRemote(items))
    vi.spyOn(mail.runtime.parts.bots.botItems, 'chatRootOf').mockImplementation((id) => id)
    vi.spyOn(mail.runtime.parts.bots.botItems, 'changed').mockImplementation(() => {})
    vi.spyOn(mail.runtime.parts.bots.botItems.numbers, 'saw').mockImplementation(() => {})

    ensureHomeMock.mockReset()
    ensureHomeMock.mockImplementation(async () => RANGER_THREAD)

    sendToSessionMock.mockReset()
    sendToSessionMock.mockImplementation(async (_botId: string, sessionId: string) => ({
      sessionId,
      outcome: {
        kind: 'sent',
        clientMessageId: 'msg_handover_turn_1',
        commandFingerprint: 'fp_1',
        submission: { clientMessageId: 'msg_handover_turn_1', dispatchState: 'accepted' }
      },
      fingerprint: 'fp_1'
    }))

    startBotSession.mockReset()
    startBotSession.mockImplementation(async () => {
      sessionsOf.ranger!.push(RANGER_NEW_CHAT)
      sessionRecords.set(
        RANGER_NEW_CHAT,
        makeBotRecord('Fresh Architecture', RANGER_NEW_CHAT, 'folder-ranger')
      )
      return RANGER_NEW_CHAT
    })
  })

  afterEach(() => {
    setStructuredAgentSessionHost(null)
    items.dispose()
    vi.restoreAllMocks()
    harness.cleanup()
  })

  const messageCount = () => mail.db.db.prepare('SELECT COUNT(*) AS n FROM messages').get()
  const botRequestCount = () => mail.db.db.prepare('SELECT COUNT(*) AS n FROM bot_requests').get()

  it('delivers visibly into the target sibling chat with a do-not-reply contract and zero reply loop', async () => {
    const receipt = await mail.sent(RANGER_THREAD, {
      to: 'bot:Ranger',
      chat: RANGER_CHAT,
      type: 'handover',
      subject: 'Move systems architecture discussion',
      body: 'Continue the storage layout design directly with the owner.'
    })

    expect(receipt).toMatchObject({
      handover: {
        delivered: true,
        botId: 'ranger',
        botName: 'Ranger',
        fromChatId: RANGER_THREAD,
        targetChatId: RANGER_CHAT,
        targetSessionId: RANGER_CHAT,
        targetChatTitle: 'Systems Architecture',
        clientMessageId: 'msg_handover_turn_1'
      },
      next: expect.stringContaining('one-way')
    })

    expect(sendToSessionMock).toHaveBeenCalledTimes(1)
    const [botId, targetSessionId, deliveredText, _run, senderSource] =
      sendToSessionMock.mock.calls[0]!
    expect(botId).toBe('ranger')
    expect(targetSessionId).toBe(RANGER_CHAT)
    expect(deliveredText).toContain('Letter Revisions')
    expect(deliveredText).toContain(`chat:${RANGER_THREAD}`)
    expect(deliveredText).toContain('Subject: Move systems architecture discussion')
    expect(deliveredText).toContain('Continue the storage layout design directly with the owner.')
    expect(deliveredText).toMatch(/one-way handover/i)
    expect(deliveredText).toMatch(/do not reply back/i)
    // Delivered as a visible agent-origin turn, NOT an orchestration mail-notice.
    expect(senderSource).toMatchObject({
      kind: 'agent',
      orchestration: null,
      senders: [
        expect.objectContaining({
          bot: true,
          party: expect.objectContaining({
            address: `orca_session_id:${RANGER_THREAD}`,
            orcaSessionId: RANGER_THREAD
          })
        })
      ]
    })

    // Strictly one-way: zero mailbox rows, zero bot_requests waiters, zero mail wakes, zero polling cards.
    expect(messageCount()).toEqual({ n: 0 })
    expect(botRequestCount()).toEqual({ n: 0 })
    expect(mail.runtime.parts.mail.notifyMessageArrived).not.toHaveBeenCalled()
    expect(cards).toHaveLength(0)
  })

  it('supports direct orca_session_id targeting, default Home Chat targeting from a side chat, and --chat new', async () => {
    const bySession = await mail.sent(RANGER_THREAD, {
      to: `orca_session_id:${RANGER_CHAT}`,
      type: 'handover',
      subject: 'Direct session handover',
      body: 'Take this thread over.'
    })
    expect(bySession.handover).toMatchObject({
      delivered: true,
      targetChatId: RANGER_CHAT,
      targetSessionId: RANGER_CHAT
    })

    const toHome = await mail.sent(RANGER_CHAT, {
      to: 'bot:Ranger',
      type: 'handover',
      subject: 'Back to Home Chat',
      body: 'Continue in Home Chat.'
    })
    expect(toHome.handover).toMatchObject({
      delivered: true,
      fromChatId: RANGER_CHAT,
      targetChatId: RANGER_THREAD,
      targetSessionId: RANGER_THREAD
    })

    const toNew = await mail.sent(RANGER_THREAD, {
      to: 'bot:Ranger',
      chat: 'new',
      type: 'handover',
      subject: 'Fresh Architecture',
      body: 'Start a dedicated chat for this.'
    })
    expect(toNew.handover).toMatchObject({
      delivered: true,
      targetChatId: RANGER_NEW_CHAT,
      targetSessionId: RANGER_NEW_CHAT,
      createdChat: true
    })
    expect(startBotSession).toHaveBeenCalledTimes(1)
    expect(mail.publishTab).toHaveBeenCalled()
  })

  it('rejects cross-bot, self-handover, unknown, closed, paused, worker, group, cross-person, and non-owner turns before any delivery', async () => {
    // Cross-bot by bot name
    await expect(
      mail.send(RANGER_THREAD, {
        to: 'bot:Docs',
        type: 'handover',
        subject: 'Wrong bot',
        body: 'Should fail.'
      })
    ).rejects.toMatchObject({ code: 'forbidden' })

    // Cross-bot by session address
    await expect(
      mail.send(RANGER_THREAD, {
        to: `orca_session_id:${DOCS_CHAT}`,
        type: 'handover',
        subject: 'Wrong bot session'
      })
    ).rejects.toMatchObject({ code: 'forbidden' })

    // Self-handover (Home -> Home via alias, explicit --chat, or session address)
    for (const selfParams of [
      { to: 'bot:Ranger' },
      { to: 'bot:Ranger', chat: RANGER_THREAD },
      { to: `orca_session_id:${RANGER_THREAD}` }
    ]) {
      await expect(
        mail.send(RANGER_THREAD, { ...selfParams, type: 'handover', subject: 'Self loop' })
      ).rejects.toMatchObject({ code: 'bot_self' })
    }

    // Unknown target chat
    await expect(
      mail.send(RANGER_THREAD, {
        to: 'bot:Ranger',
        chat: UNKNOWN_CHAT,
        type: 'handover',
        subject: 'Missing chat'
      })
    ).rejects.toMatchObject({ code: 'bot_chat_not_found' })

    // Closed target chat
    await expect(
      mail.send(RANGER_THREAD, {
        to: 'bot:Ranger',
        chat: RANGER_CLOSED_CHAT,
        type: 'handover',
        subject: 'Closed chat'
      })
    ).rejects.toMatchObject({ code: 'bot_chat_closed' })

    // Cross-person boundary (owner chat -> teammate chat)
    await expect(
      mail.send(RANGER_THREAD, {
        to: 'bot:Ranger',
        chat: RANGER_TEAMMATE_CHAT,
        type: 'handover',
        subject: 'Cross scope'
      })
    ).rejects.toMatchObject({ code: 'forbidden' })

    // Non-owner turn (Slack channel member prompting owner chat cannot escalate via handover)
    journals[RANGER_THREAD] = [message('slack-member-ask', askedBy('U_DANA', 'Dana', 'member'))]
    await expect(
      mail.send(RANGER_THREAD, {
        to: 'bot:Ranger',
        chat: RANGER_CHAT,
        type: 'handover',
        subject: 'Injected handover'
      })
    ).rejects.toMatchObject({ code: 'forbidden' })
    journals[RANGER_THREAD] = [message('owner-turn-1', { typedBy: { by: 'host' } })]

    // Worker Dispatch caller cannot initiate same-bot handover
    dispatchWorker(mail.db)
    await expect(
      mail.send(WORKER, {
        to: 'bot:Ranger',
        chat: RANGER_CHAT,
        type: 'handover',
        subject: 'Worker handover'
      })
    ).rejects.toMatchObject({ code: 'bot_request_worker' })

    // Sessionless caller spoofing a chat --from is refused by the RPC session-caller fence
    await expect(
      harness.call(
        'orchestration.send',
        {
          from: `orca_session_id:${RANGER_THREAD}`,
          to: 'bot:Ranger',
          chat: RANGER_CHAT,
          type: 'handover',
          subject: 'Spoofed caller'
        },
        { runtime: mail.runtime }
      )
    ).rejects.toMatchObject({ code: 'session_caller_chat_not_declarable' })

    // Terminal caller (no verified bot chat session) is refused by handover authorization
    await expect(
      harness.call(
        'orchestration.send',
        {
          from: 'term_1',
          to: 'bot:Ranger',
          chat: RANGER_CHAT,
          type: 'handover',
          subject: 'Terminal caller'
        },
        { runtime: mail.runtime }
      )
    ).rejects.toMatchObject({ code: 'forbidden' })

    // Group member session cannot hand over
    await expect(
      harness.call(
        'orchestration.send',
        {
          from: `orca_session_id:${GROUP_MEMBER_CHAT}`,
          to: 'bot:Ranger',
          chat: RANGER_CHAT,
          type: 'handover',
          subject: 'Group handover'
        },
        { runtime: mail.runtime, orchestrationCaller: caller(GROUP_MEMBER_CHAT) }
      )
    ).rejects.toMatchObject({ code: 'invalid_argument' })

    // Paused bot rejected
    mail.bots[0]!.paused = true
    await expect(
      mail.send(RANGER_THREAD, {
        to: 'bot:Ranger',
        chat: RANGER_CHAT,
        type: 'handover',
        subject: 'Paused bot'
      })
    ).rejects.toMatchObject({ code: 'bot_paused' })

    expect(sendToSessionMock).not.toHaveBeenCalled()
    expect(messageCount()).toEqual({ n: 0 })
    expect(botRequestCount()).toEqual({ n: 0 })
  })

  it('transfers open --item ownership cleanly after delivery without duplicate wake mail, and refuses invalid items or failed deliveries without stranding ownership', async () => {
    const rangerItem = items.get(
      items.add(
        {
          ownerBotId: 'ranger',
          chatId: RANGER_THREAD,
          source: { kind: 'home', title: 'Letter Revisions' },
          title: 'Revise storage architecture spec',
          status: 'working',
          links: [
            { kind: 'pr', ref: 'stablyai/orca#99415' },
            { kind: 'file', ref: 'docs/architecture.md' }
          ]
        },
        RANGER_ACTOR,
        1_000
      ).uid
    )!
    const docsItem = items.get(
      items.add(
        {
          ownerBotId: 'docs',
          chatId: DOCS_CHAT,
          source: { kind: 'home', title: 'Docs Home' },
          title: 'Docs-owned item',
          status: 'working',
          links: []
        },
        DOCS_ACTOR,
        1_100
      ).uid
    )!
    const closedItem = items.get(
      items.add(
        {
          ownerBotId: 'ranger',
          chatId: RANGER_THREAD,
          source: { kind: 'home', title: 'Letter Revisions' },
          title: 'Already done',
          status: 'working',
          links: []
        },
        RANGER_ACTOR,
        1_200
      ).uid
    )!
    items.close(closedItem.uid, 'done', 'Finished', RANGER_ACTOR, undefined, 1_300)

    // 1. Cross-bot item rejected BEFORE delivery
    await expect(
      mail.send(RANGER_THREAD, {
        to: 'bot:Ranger',
        chat: RANGER_CHAT,
        item: String(docsItem.number),
        type: 'handover',
        subject: 'Steal item'
      })
    ).rejects.toMatchObject({ code: 'not_owner' })
    expect(sendToSessionMock).not.toHaveBeenCalled()

    // 2. Non-existent item rejected BEFORE delivery
    await expect(
      mail.send(RANGER_THREAD, {
        to: 'bot:Ranger',
        chat: RANGER_CHAT,
        item: '999',
        type: 'handover',
        subject: 'Missing item'
      })
    ).rejects.toMatchObject({ code: 'not_found' })
    expect(sendToSessionMock).not.toHaveBeenCalled()

    // 3. Closed item rejected BEFORE delivery
    await expect(
      mail.send(RANGER_THREAD, {
        to: 'bot:Ranger',
        chat: RANGER_CHAT,
        item: String(closedItem.number),
        type: 'handover',
        subject: 'Closed item'
      })
    ).rejects.toMatchObject({ code: 'item_closed' })
    expect(sendToSessionMock).not.toHaveBeenCalled()

    // 4. Delivery failure must NOT mutate item ownership or leave stray reassigned events
    sendToSessionMock.mockResolvedValueOnce({
      sessionId: RANGER_CHAT,
      outcome: {
        kind: 'refused',
        refusal: { code: 'agent_session_closed', message: 'Target session closed mid-send.' }
      },
      fingerprint: 'fp_fail'
    })
    await expect(
      mail.send(RANGER_THREAD, {
        to: 'bot:Ranger',
        chat: RANGER_CHAT,
        item: String(rangerItem.number),
        type: 'handover',
        subject: 'Failed delivery'
      })
    ).rejects.toMatchObject({ code: 'delivery_failed' })
    expect(items.get(rangerItem.uid)?.chatId).toBe(RANGER_THREAD)
    expect(items.events(rangerItem.uid, 0, 20).map((e) => e.kind)).toEqual(['made'])

    // 5. Delivery failure on --chat new closes the newly created chat and leaves item intact
    sendToSessionMock.mockResolvedValueOnce({
      sessionId: RANGER_NEW_CHAT,
      outcome: {
        kind: 'sent',
        clientMessageId: 'msg_rej',
        commandFingerprint: 'fp_rej',
        submission: {
          clientMessageId: 'msg_rej',
          dispatchState: 'rejected',
          reason: 'Provider refused launch'
        }
      },
      fingerprint: 'fp_rej'
    })
    await expect(
      mail.send(RANGER_THREAD, {
        to: 'bot:Ranger',
        chat: 'new',
        item: String(rangerItem.number),
        type: 'handover',
        subject: 'Failed new chat'
      })
    ).rejects.toMatchObject({ code: 'delivery_failed' })
    expect(closeBotSession).toHaveBeenCalledWith(RANGER_NEW_CHAT)
    expect(items.get(rangerItem.uid)?.chatId).toBe(RANGER_THREAD)

    // 6. Successful handover delivers visibly and transfers item ownership cleanly
    const changedSpy = vi.spyOn(mail.runtime.parts.bots.botItems, 'changed')
    const receipt = await mail.sent(RANGER_THREAD, {
      to: 'bot:Ranger',
      chat: RANGER_CHAT,
      item: String(rangerItem.number),
      type: 'handover',
      subject: 'Hand over storage spec',
      body: 'Architecture chat should drive this from here.'
    })

    expect(changedSpy).toHaveBeenCalledWith([
      expect.objectContaining({ uid: rangerItem.uid, ownerBotId: 'ranger' })
    ])
    expect(receipt.handover).toMatchObject({
      delivered: true,
      fromChatId: RANGER_THREAD,
      targetChatId: RANGER_CHAT,
      transferredItem: {
        number: rangerItem.number,
        uid: rangerItem.uid,
        title: 'Revise storage architecture spec',
        previousChatId: RANGER_THREAD
      }
    })
    expect(receipt.handover.transferredItem.eventId).toMatch(/^e\d+$/)

    const deliveredText = String(sendToSessionMock.mock.calls.at(-1)?.[2] ?? '')
    expect(deliveredText).toContain(`Requested item transfer: #${rangerItem.number}`)
    expect(deliveredText).toContain('Revise storage architecture spec')
    expect(deliveredText).toContain(`orca bot item show ${rangerItem.number}`)
    expect(deliveredText).toContain('the person this chat is for')
    expect(deliveredText).not.toContain('with your owner')
    expect(deliveredText).not.toContain('now owned by this chat')
    expect(deliveredText).not.toContain('Transferred item:')
    expect(deliveredText).toContain('stablyai/orca#99415')
    expect(deliveredText).toContain('docs/architecture.md')

    // Item ownership moved to target chat; links preserved; audit event recorded; zero duplicate owed mail.
    const updated = items.get(rangerItem.uid)!
    expect(updated.chatId).toBe(RANGER_CHAT)
    expect(items.links(rangerItem.uid).map((l) => `${l.kind}:${l.ref}`)).toEqual([
      'file:docs/architecture.md',
      'pr:stablyai/orca#99415'
    ])
    const events = items.events(rangerItem.uid, 0, 20)
    expect(events.map((e) => e.kind)).toEqual(['made', 'reassigned'])
    expect(events.at(-1)?.data).toMatchObject({
      note: expect.stringContaining('Hand over storage spec')
    })
    expect(items.owedMail(0).mails).toHaveLength(0)

    // Subsequent owner comment routes to the new owning chat, not the sending chat.
    items.ownerComment(rangerItem.uid, 'Looks great, keep going!', { kind: 'owner' }, [], 5_000)
    const followUp = items.owedMail(0).mails
    expect(followUp).toHaveLength(1)
    expect(followUp[0]!.chatId).toBe(RANGER_CHAT)
  })

  it('replays an accepted handover receipt without double-delivering or double-transferring', async () => {
    const first = await mail.sent(RANGER_THREAD, {
      to: 'bot:Ranger',
      chat: RANGER_CHAT,
      type: 'handover',
      subject: 'Idempotent handover',
      body: 'Deliver once.'
    })
    expect(sendToSessionMock).toHaveBeenCalledTimes(1)

    const replayed = await harness.call(
      'orchestration.send',
      {
        from: `orca_session_id:${RANGER_THREAD}`,
        to: 'bot:Ranger',
        chat: RANGER_CHAT,
        type: 'handover',
        subject: 'Idempotent handover',
        body: 'Deliver once.'
      },
      {
        runtime: mail.runtime,
        orchestrationCaller: caller(RANGER_THREAD),
        replayedMutationReceipt: first
      }
    )

    expect(replayed).toEqual(first)
    expect(sendToSessionMock).toHaveBeenCalledTimes(1)
  })

  it('mints a valid structured-session operation ID accepted by real command admission for CLI mutation UUIDs and reuses it on retry', async () => {
    const cliMutation = {
      callerFingerprint: 'fp-cli-local',
      requestId: '11111111-2222-4333-8444-555555555555',
      method: 'orchestration.send',
      payloadHash: 'hash-cli-local'
    }

    // Attempt 1 fails transiently after attempting delivery; capture the operationId it sent.
    sendToSessionMock.mockRejectedValueOnce(new Error('transient transport drop'))
    await expect(
      harness.call(
        'orchestration.send',
        {
          from: `orca_session_id:${RANGER_THREAD}`,
          to: 'bot:Ranger',
          chat: RANGER_CHAT,
          type: 'handover',
          subject: 'CLI handover operation ID',
          body: 'Deliver cleanly.'
        },
        {
          runtime: mail.runtime,
          orchestrationCaller: caller(RANGER_THREAD),
          orchestrationMutation: cliMutation
        }
      )
    ).rejects.toMatchObject({ code: 'delivery_failed' })

    // Attempt 2 retries with the same CLI mutation request ID and succeeds.
    await harness.call(
      'orchestration.send',
      {
        from: `orca_session_id:${RANGER_THREAD}`,
        to: 'bot:Ranger',
        chat: RANGER_CHAT,
        type: 'handover',
        subject: 'CLI handover operation ID',
        body: 'Deliver cleanly.'
      },
      {
        runtime: mail.runtime,
        orchestrationCaller: caller(RANGER_THREAD),
        orchestrationMutation: cliMutation
      }
    )

    expect(sendToSessionMock).toHaveBeenCalledTimes(2)
    const readMessageId = (value: unknown): string | undefined =>
      value &&
      typeof value === 'object' &&
      'messageId' in value &&
      typeof value.messageId === 'string'
        ? value.messageId
        : undefined
    const firstOpId = readMessageId(sendToSessionMock.mock.calls[0]?.[3])
    const secondOpId = readMessageId(sendToSessionMock.mock.calls[1]?.[3])
    expect(typeof firstOpId).toBe('string')
    expect(firstOpId).toBe(secondOpId)
    expect(parseAgentSessionOperationTimestamp(firstOpId!)).not.toBeNull()

    // Verify against real structured-session command admission: old `handover:<uuid>` format is
    // refused as invalid, whereas our emitted operation ID passes format admission cleanly.
    const probeAdmission = (clientOperationId: string) =>
      admitCommandReceiptMutation(
        {
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: admission only reads selectWritableRecord before returning missing.
          store: { selectWritableRecord: () => ({ kind: 'missing' as const }) } as never,
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: adapter is not reached after missing session refusal.
          adapter: {} as never,
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: agents registry is not reached after missing session refusal.
          agents: {} as never,
          journal: () => undefined,
          publish: () => {},
          wakeDelivery: () => {},
          now: () => 1_700_000_000_000,
          logger: { warn: () => {}, error: () => {} },
          callerKey: 'bot-chat:ranger',
          envelope: {
            sessionId: RANGER_CHAT,
            clientOperationId,
            expectedRuntimeFence: null,
            payloadFingerprint: 'fp-test'
          },
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: plan is not reached after missing session refusal.
          plan: {} as never
        },
        'fp-test',
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: commandReceipt is not reached after missing session refusal.
        {} as never
      )

    const invalidProbe = await probeAdmission(`handover:${cliMutation.requestId}`)
    expect(invalidProbe.ok).toBe(false)
    if (!invalidProbe.ok) {
      expect(invalidProbe.refusal.code).toBe('agent_session_operation_invalid')
    }

    const validProbe = await probeAdmission(firstOpId!)
    expect(validProbe.ok).toBe(false)
    if (!validProbe.ok) {
      expect(validProbe.refusal.code).toBe('agent_session_ownership_unknown')
    }
  })

  it('does not transfer item ownership when target turn acceptance is still pending or unknown', async () => {
    const rangerActor = { kind: 'bot', botId: 'ranger', chatId: RANGER_THREAD } as const
    const { uid } = items.add(
      {
        ownerBotId: 'ranger',
        chatId: RANGER_THREAD,
        source: { kind: 'home', title: 'Letter Revisions' },
        title: 'Pending acceptance item',
        status: 'working',
        links: []
      },
      rangerActor,
      1_000
    )
    const itemNumber = items.get(uid)!.number

    sendToSessionMock.mockResolvedValueOnce({
      sessionId: RANGER_CHAT,
      outcome: {
        kind: 'sent',
        clientMessageId: 'msg_pending_1',
        commandFingerprint: 'fp_pending_1',
        submission: {
          clientMessageId: 'msg_pending_1',
          dispatchState: 'pending',
          reason: null
        }
      },
      fingerprint: 'fp_pending_1'
    })

    const receipt = await mail.sent(RANGER_THREAD, {
      to: 'bot:Ranger',
      chat: RANGER_CHAT,
      item: String(itemNumber),
      type: 'handover',
      subject: 'Slow target start',
      body: 'Continue when ready.'
    })

    expect(receipt.handover).toMatchObject({
      delivered: false,
      pending: true,
      targetChatId: RANGER_CHAT,
      itemNotTransferred: {
        number: itemNumber,
        uid,
        code: 'delivery_pending',
        reason: expect.stringMatching(/unchanged.*will not transfer automatically/i)
      }
    })
    expect(receipt.handover.itemNotTransferred?.reason).not.toMatch(/remained on the sending chat/i)
    expect(receipt.handover.itemNotTransferred?.reason).toContain(`orca agent read ${RANGER_CHAT}`)
    expect(receipt.handover.itemNotTransferred?.reason).toContain(
      `orca bot item show ${itemNumber}`
    )
    expect(receipt.handover.itemNotTransferred?.reason).toMatch(/cannot verify acceptance/i)
    expect(receipt.handover.itemNotTransferred?.reason).toMatch(/do not resend/i)
    expect(receipt.handover.transferredItem).toBeUndefined()
    expect(receipt.next).toMatch(/pending/i)
    expect(receipt.next).toContain(`orca agent read ${RANGER_CHAT}`)
    expect(receipt.next).toContain(`orca bot item show ${itemNumber}`)
    expect(receipt.next).toMatch(/will not transfer automatically/i)
    expect(receipt.next).toMatch(/leave .*ownership unchanged/i)
    expect(items.get(uid)?.chatId).toBe(RANGER_THREAD)
    expect(items.events(uid, 0, 20).map((e) => e.kind)).toEqual(['made'])

    // Unknown settlement on --chat new also leaves item untouched and keeps the new chat open.
    sendToSessionMock.mockResolvedValueOnce({
      sessionId: RANGER_NEW_CHAT,
      outcome: {
        kind: 'sent',
        clientMessageId: 'msg_unknown_1',
        commandFingerprint: 'fp_unknown_1',
        submission: {
          clientMessageId: 'msg_unknown_1',
          dispatchState: 'unknown',
          reason: 'Timed out waiting for ack'
        }
      },
      fingerprint: 'fp_unknown_1'
    })
    const newChatPending = await mail.sent(RANGER_THREAD, {
      to: 'bot:Ranger',
      chat: 'new',
      item: String(itemNumber),
      type: 'handover',
      subject: 'Slow new chat'
    })
    expect(newChatPending.handover).toMatchObject({
      delivered: false,
      pending: true,
      createdChat: true,
      targetChatId: RANGER_NEW_CHAT,
      itemNotTransferred: { number: itemNumber, code: 'delivery_pending' }
    })
    expect(closeBotSession).not.toHaveBeenCalled()
    expect(items.get(uid)?.chatId).toBe(RANGER_THREAD)
  })

  it('does not transfer item ownership when the handover turn is queued behind an active turn', async () => {
    const rangerActor = { kind: 'bot', botId: 'ranger', chatId: RANGER_THREAD } as const
    const { uid } = items.add(
      {
        ownerBotId: 'ranger',
        chatId: RANGER_THREAD,
        source: { kind: 'home', title: 'Letter Revisions' },
        title: 'Queued handover item',
        status: 'working',
        links: []
      },
      rangerActor,
      1_000
    )
    const itemNumber = items.get(uid)!.number

    sendToSessionMock.mockResolvedValueOnce({
      sessionId: RANGER_CHAT,
      outcome: {
        kind: 'queued',
        clientMessageId: 'msg_queued_1',
        commandFingerprint: 'fp_queued_1',
        queued: {
          messageId: 'msg_queued_1',
          state: 'queued',
          position: 1
        }
      },
      fingerprint: 'fp_queued_1'
    })

    const receipt = await mail.sent(RANGER_THREAD, {
      to: 'bot:Ranger',
      chat: RANGER_CHAT,
      item: String(itemNumber),
      type: 'handover',
      subject: 'Busy target chat',
      body: 'Pick up after current turn.'
    })

    expect(receipt.handover).toMatchObject({
      delivered: false,
      queued: true,
      targetChatId: RANGER_CHAT,
      clientMessageId: 'msg_queued_1',
      itemNotTransferred: {
        number: itemNumber,
        uid,
        code: 'delivery_queued',
        reason: expect.stringMatching(/unchanged.*will not transfer automatically/i)
      }
    })
    expect(receipt.handover.itemNotTransferred?.reason).not.toMatch(/remained on the sending chat/i)
    expect(receipt.handover.itemNotTransferred?.reason).toContain(`orca agent read ${RANGER_CHAT}`)
    expect(receipt.handover.itemNotTransferred?.reason).toContain(
      `orca bot item show ${itemNumber}`
    )
    expect(receipt.handover.itemNotTransferred?.reason).toMatch(/cannot verify acceptance/i)
    expect(receipt.handover.itemNotTransferred?.reason).toMatch(/do not resend/i)
    expect(receipt.handover.transferredItem).toBeUndefined()
    expect(receipt.next).toMatch(/queued/i)
    expect(receipt.next).toContain(`orca agent read ${RANGER_CHAT}`)
    expect(receipt.next).toContain(`orca bot item show ${itemNumber}`)
    expect(receipt.next).toMatch(/ownership is unchanged/i)
    expect(receipt.next).toMatch(/will not transfer automatically/i)
    expect(receipt.next).toMatch(/leave .*ownership unchanged/i)
    expect(items.get(uid)?.chatId).toBe(RANGER_THREAD)
    expect(items.events(uid, 0, 20).map((e) => e.kind)).toEqual(['made'])
  })

  it('recovers a committed item transfer immediately when store.reassign rejects once with items_unavailable after committing', async () => {
    const rangerActor = { kind: 'bot', botId: 'ranger', chatId: RANGER_THREAD } as const
    const { uid } = items.add(
      {
        ownerBotId: 'ranger',
        chatId: RANGER_THREAD,
        source: { kind: 'home', title: 'Letter Revisions' },
        title: 'Lost worker reply after commit',
        status: 'working',
        links: []
      },
      rangerActor,
      1_000
    )
    const itemNumber = items.get(uid)!.number
    const baseRemote = memoryBotItemsRemote(items)
    const changedSpy = vi.spyOn(mail.runtime.parts.bots.botItems, 'changed')
    const seenKeys: (string | undefined)[] = []
    let calls = 0
    vi.spyOn(mail.runtime.parts.bots.botItems, 'store').mockReturnValue({
      ...baseRemote,
      reassign: async (...args) => {
        calls += 1
        seenKeys.push(args[3]?.idempotencyKey)
        if (calls === 1) {
          // Commit lands in SQLite, then the DB worker response is lost.
          await baseRemote.reassign(...args)
          throw new BotItemError(
            'items_unavailable',
            'Lost DB worker response; write may have landed.'
          )
        }
        return baseRemote.reassign(...args)
      }
    })

    const receipt = await mail.sent(RANGER_THREAD, {
      to: 'bot:Ranger',
      chat: RANGER_CHAT,
      item: String(itemNumber),
      type: 'handover',
      subject: 'Immediate recovery on lost reply'
    })

    expect(calls).toBe(2)
    expect(seenKeys[0]).toBeTruthy()
    expect(seenKeys[1]).toBe(seenKeys[0])
    expect(changedSpy).toHaveBeenCalledWith([
      expect.objectContaining({ uid, ownerBotId: 'ranger' })
    ])
    expect(receipt.handover).toMatchObject({
      delivered: true,
      targetChatId: RANGER_CHAT,
      transferredItem: {
        number: itemNumber,
        uid,
        title: 'Lost worker reply after commit',
        previousChatId: RANGER_THREAD
      }
    })
    expect(receipt.handover.transferredItem?.eventId).toMatch(/^e\d+$/)
    expect(receipt.handover.itemNotTransferred).toBeUndefined()
    expect(receipt.handover.itemTransferUncertain).toBeUndefined()
    expect(items.get(uid)?.chatId).toBe(RANGER_CHAT)
    expect(items.events(uid, 0, 20).filter((e) => e.kind === 'reassigned')).toHaveLength(1)
  })

  it('reports itemTransferUncertain when items_unavailable persists and upgrades the durable receipt on replay without resending', async () => {
    const rangerActor = { kind: 'bot', botId: 'ranger', chatId: RANGER_THREAD } as const
    const { uid } = items.add(
      {
        ownerBotId: 'ranger',
        chatId: RANGER_THREAD,
        source: { kind: 'home', title: 'Letter Revisions' },
        title: 'Sustained items_unavailable commit',
        status: 'working',
        links: []
      },
      rangerActor,
      1_000
    )
    const itemNumber = items.get(uid)!.number
    const baseRemote = memoryBotItemsRemote(items)
    const changedSpy = vi.spyOn(mail.runtime.parts.bots.botItems, 'changed')
    let workerUnavailable = true
    let committedFirstWrite = false
    vi.spyOn(mail.runtime.parts.bots.botItems, 'store').mockReturnValue({
      ...baseRemote,
      reassign: async (...args) => {
        if (workerUnavailable) {
          if (!committedFirstWrite) {
            committedFirstWrite = true
            await baseRemote.reassign(...args)
          }
          throw new BotItemError('items_unavailable', 'DB worker timed out after write.')
        }
        return baseRemote.reassign(...args)
      }
    })

    const requestId = '55555555-6666-4777-8888-999999999999'
    const params = {
      from: `orca_session_id:${RANGER_THREAD}`,
      to: 'bot:Ranger',
      chat: RANGER_CHAT,
      item: String(itemNumber),
      type: 'handover' as const,
      subject: 'Uncertain item transfer recovery'
    }
    const rpcRequest = {
      id: requestId,
      authToken: 'test-auth-token',
      method: 'orchestration.send',
      orchestrationRequestId: requestId,
      params
    }
    const sessionCaller = caller(RANGER_THREAD)
    const invoke = (mutation: Parameters<Parameters<OrchestrationMutationExecutor['run']>[2]>[0]) =>
      harness.call('orchestration.send', params, {
        runtime: mail.runtime,
        orchestrationCaller: sessionCaller,
        orchestrationMutation: mutation?.identity,
        recordMutationReceipt: mutation?.recordReceipt,
        checkpointMutationReceipt: mutation?.checkpointReceipt,
        pendingMutationCheckpoint: mutation?.pendingCheckpoint,
        markMutationEffectPossible: mutation?.markEffectPossible,
        replayedMutationReceipt: mutation?.replayedReceipt
      })

    // Attempt 1: turn delivers, commit lands, but both initial & immediate recovery fail with items_unavailable.
    const first = await new OrchestrationMutationExecutor(mail.runtime).run(
      rpcRequest,
      params,
      invoke,
      'fp-cli-uncertain',
      sessionCaller
    )

    expect(sendToSessionMock).toHaveBeenCalledTimes(1)
    expect(changedSpy).not.toHaveBeenCalled()
    expect(first).toMatchObject({
      handover: {
        delivered: true,
        targetChatId: RANGER_CHAT,
        itemTransferUncertain: {
          number: itemNumber,
          uid,
          code: 'items_unavailable',
          reason: expect.stringMatching(/timed out/i)
        }
      },
      next: expect.stringContaining(`orca bot item show ${itemNumber}`)
    })
    expect(first).not.toMatchObject({ handover: { itemNotTransferred: expect.anything() } })
    expect(first).not.toMatchObject({ handover: { transferredItem: expect.anything() } })
    expect(first).not.toHaveProperty('__orcaHandoverItemRecovery')
    if (first && typeof first === 'object' && 'next' in first && typeof first.next === 'string') {
      expect(first.next).toMatch(/do not resend/i)
      expect(first.next).toMatch(/blindly reassign/i)
    }

    // Attempt 2: DB worker returns (even if bot is paused!) -> same-request retry recovers transferredItem without resending!
    workerUnavailable = false
    mail.bots[0]!.paused = true
    const recovered = await new OrchestrationMutationExecutor(mail.runtime).run(
      { ...rpcRequest, orchestrationContractVersion: ORCHESTRATION_REPLAY_ONLY_CONTRACT_VERSION },
      params,
      invoke,
      'fp-cli-uncertain',
      sessionCaller
    )
    mail.bots[0]!.paused = false

    expect(sendToSessionMock).toHaveBeenCalledTimes(1)
    expect(changedSpy).toHaveBeenCalledWith([
      expect.objectContaining({ uid, ownerBotId: 'ranger' })
    ])
    expect(recovered).toMatchObject({
      handover: {
        delivered: true,
        targetChatId: RANGER_CHAT,
        transferredItem: {
          number: itemNumber,
          uid,
          previousChatId: RANGER_THREAD
        }
      },
      mutation: { requestId, replayed: true }
    })
    expect(recovered).not.toMatchObject({ handover: { itemTransferUncertain: expect.anything() } })
    expect(recovered).not.toMatchObject({ handover: { itemNotTransferred: expect.anything() } })
    expect(items.events(uid, 0, 20).filter((e) => e.kind === 'reassigned')).toHaveLength(1)

    // Attempt 3: upgraded durable receipt replays cleanly without invoking the handler again.
    const settledReplay = await new OrchestrationMutationExecutor(mail.runtime).run(
      rpcRequest,
      params,
      () => {
        throw new Error('settled handover receipt should replay without observing again')
      },
      'fp-cli-uncertain',
      sessionCaller
    )
    expect(settledReplay).toMatchObject({
      handover: { delivered: true, transferredItem: { number: itemNumber, uid } },
      mutation: { requestId, replayed: true }
    })
  })

  it('keeps itemTransferUncertain while DB stays unavailable and resolves to definite itemNotTransferred if uncommitted item moved concurrently', async () => {
    const rangerActor = { kind: 'bot', botId: 'ranger', chatId: RANGER_THREAD } as const
    const concurrentChat = '88888888-8888-4888-8888-888888888888'
    const { uid } = items.add(
      {
        ownerBotId: 'ranger',
        chatId: RANGER_THREAD,
        source: { kind: 'home', title: 'Letter Revisions' },
        title: 'Uncommitted then moved concurrently',
        status: 'working',
        links: []
      },
      rangerActor,
      1_000
    )
    const itemNumber = items.get(uid)!.number
    const baseRemote = memoryBotItemsRemote(items)
    let workerUnavailable = true
    vi.spyOn(mail.runtime.parts.bots.botItems, 'store').mockReturnValue({
      ...baseRemote,
      reassign: async (...args) => {
        if (workerUnavailable) {
          throw new BotItemError('items_unavailable', 'DB worker unreachable.')
        }
        return baseRemote.reassign(...args)
      }
    })

    const requestId = '66666666-7777-4888-8999-000000000000'
    const params = {
      from: `orca_session_id:${RANGER_THREAD}`,
      to: 'bot:Ranger',
      chat: RANGER_CHAT,
      item: String(itemNumber),
      type: 'handover' as const,
      subject: 'Uncommitted uncertain then concurrent move'
    }
    const rpcRequest = {
      id: requestId,
      authToken: 'test-auth-token',
      method: 'orchestration.send',
      orchestrationRequestId: requestId,
      params
    }
    const sessionCaller = caller(RANGER_THREAD)
    const invoke = (mutation: Parameters<Parameters<OrchestrationMutationExecutor['run']>[2]>[0]) =>
      harness.call('orchestration.send', params, {
        runtime: mail.runtime,
        orchestrationCaller: sessionCaller,
        orchestrationMutation: mutation?.identity,
        recordMutationReceipt: mutation?.recordReceipt,
        checkpointMutationReceipt: mutation?.checkpointReceipt,
        pendingMutationCheckpoint: mutation?.pendingCheckpoint,
        markMutationEffectPossible: mutation?.markEffectPossible,
        replayedMutationReceipt: mutation?.replayedReceipt
      })

    // Attempt 1: DB down -> uncertain.
    const first = await new OrchestrationMutationExecutor(mail.runtime).run(
      rpcRequest,
      params,
      invoke,
      'fp-cli-uncertain-2',
      sessionCaller
    )
    expect(first).toMatchObject({
      handover: {
        delivered: true,
        itemTransferUncertain: { number: itemNumber, code: 'items_unavailable' }
      }
    })

    // Attempt 2: DB still down -> stays uncertain without resending.
    const stillUncertain = await new OrchestrationMutationExecutor(mail.runtime).run(
      rpcRequest,
      params,
      invoke,
      'fp-cli-uncertain-2',
      sessionCaller
    )
    expect(sendToSessionMock).toHaveBeenCalledTimes(1)
    expect(stillUncertain).toMatchObject({
      handover: {
        delivered: true,
        itemTransferUncertain: { number: itemNumber, code: 'items_unavailable' }
      },
      mutation: { requestId, replayed: true }
    })

    // Attempt 3: DB returns, but another actor moved the item to concurrentChat -> settles to definite itemNotTransferred without overwriting concurrentChat.
    items.reassign(
      uid,
      { kind: 'bot', botId: 'ranger', name: 'Ranger', chatId: concurrentChat },
      rangerActor,
      {},
      2_000
    )
    workerUnavailable = false
    const settled = await new OrchestrationMutationExecutor(mail.runtime).run(
      rpcRequest,
      params,
      invoke,
      'fp-cli-uncertain-2',
      sessionCaller
    )
    expect(sendToSessionMock).toHaveBeenCalledTimes(1)
    expect(settled).toMatchObject({
      handover: {
        delivered: true,
        targetChatId: RANGER_CHAT,
        itemNotTransferred: { number: itemNumber, uid, code: 'item_changed' }
      },
      mutation: { requestId, replayed: true }
    })
    expect(settled).not.toMatchObject({ handover: { itemTransferUncertain: expect.anything() } })
    expect(items.get(uid)?.chatId).toBe(concurrentChat)
  })

  it('reports transferredItem even when post-commit store.get fails after reassign succeeds', async () => {
    const rangerActor = { kind: 'bot', botId: 'ranger', chatId: RANGER_THREAD } as const
    const { uid } = items.add(
      {
        ownerBotId: 'ranger',
        chatId: RANGER_THREAD,
        source: { kind: 'home', title: 'Letter Revisions' },
        title: 'Post-commit read failure item',
        status: 'working',
        links: []
      },
      rangerActor,
      1_000
    )
    const itemNumber = items.get(uid)!.number

    const baseRemote = memoryBotItemsRemote(items)
    const changedSpy = vi.spyOn(mail.runtime.parts.bots.botItems, 'changed')
    let reassigned = false
    vi.spyOn(mail.runtime.parts.bots.botItems, 'store').mockReturnValue({
      ...baseRemote,
      reassign: async (...args) => {
        const result = await baseRemote.reassign(...args)
        reassigned = true
        return result
      },
      get: async (id: string) => {
        if (reassigned && id === uid) {
          throw new BotItemError('items_unavailable', 'DB worker timed out after commit')
        }
        return baseRemote.get(id)
      }
    })

    const receipt = await mail.sent(RANGER_THREAD, {
      to: 'bot:Ranger',
      chat: RANGER_CHAT,
      item: String(itemNumber),
      type: 'handover',
      subject: 'Committed reassign with read timeout'
    })

    expect(receipt.handover).toMatchObject({
      delivered: true,
      targetChatId: RANGER_CHAT,
      transferredItem: {
        number: itemNumber,
        uid,
        title: 'Post-commit read failure item',
        previousChatId: RANGER_THREAD
      }
    })
    expect(receipt.handover.transferredItem?.eventId).toMatch(/^e\d+$/)
    expect(receipt.handover.itemNotTransferred).toBeUndefined()
    expect(changedSpy).toHaveBeenCalledWith([
      expect.objectContaining({ uid, ownerBotId: 'ranger' })
    ])
    expect(items.get(uid)?.chatId).toBe(RANGER_CHAT)
  })

  it('recovers a committed item transfer read-only or reports itemTransferUncertain when a resumed handover returns unknown acceptance', async () => {
    const rangerActor = { kind: 'bot', botId: 'ranger', chatId: RANGER_THREAD } as const
    const sessionCaller = caller(RANGER_THREAD)

    // Case A: reassignment committed before crash; resumed replay returns dispatchState: 'unknown'.
    const committed = items.add(
      {
        ownerBotId: 'ranger',
        chatId: RANGER_THREAD,
        source: { kind: 'home', title: 'Letter Revisions' },
        title: 'Committed before unknown replay',
        status: 'working',
        links: []
      },
      rangerActor,
      1_000
    )
    const committedNumber = items.get(committed.uid)!.number
    const requestIdA = '77777777-1111-4222-8333-444444444444'
    const paramsA = {
      from: `orca_session_id:${RANGER_THREAD}`,
      to: 'bot:Ranger',
      chat: RANGER_CHAT,
      item: String(committedNumber),
      type: 'handover' as const,
      subject: 'Committed then unknown replay'
    }
    const rpcRequestA = {
      id: requestIdA,
      authToken: 'test-auth-token',
      method: 'orchestration.send',
      orchestrationRequestId: requestIdA,
      params: paramsA
    }

    await expect(
      new OrchestrationMutationExecutor(mail.runtime).run(
        rpcRequestA,
        paramsA,
        (mutation) =>
          harness.call('orchestration.send', paramsA, {
            runtime: mail.runtime,
            orchestrationCaller: sessionCaller,
            orchestrationMutation: mutation?.identity,
            recordMutationReceipt: () => {
              throw new Error('simulated crash before saving receipt')
            },
            checkpointMutationReceipt: mutation?.checkpointReceipt,
            pendingMutationCheckpoint: mutation?.pendingCheckpoint,
            markMutationEffectPossible: mutation?.markEffectPossible,
            replayedMutationReceipt: mutation?.replayedReceipt
          }),
        'fp-cli-resumed-unknown',
        sessionCaller
      )
    ).rejects.toThrow(/simulated crash/)

    const committedEvent = items
      .events(committed.uid, 0, 20)
      .find((event) => event.kind === 'reassigned')
    expect(committedEvent).toBeDefined()

    const baseRemoteA = memoryBotItemsRemote(items)
    const reassignSpyA = vi.fn(async () => {
      throw new Error('must not start a write reassign on resumed unknown acceptance')
    })
    const storeSpyA = vi.spyOn(mail.runtime.parts.bots.botItems, 'store').mockReturnValue({
      ...baseRemoteA,
      reassign: reassignSpyA
    })
    const changedSpyA = vi.spyOn(mail.runtime.parts.bots.botItems, 'changed')
    sendToSessionMock.mockResolvedValueOnce({
      sessionId: RANGER_CHAT,
      outcome: {
        kind: 'sent',
        clientMessageId: 'msg_unknown_replay_a',
        commandFingerprint: 'fp_ura',
        submission: {
          clientMessageId: 'msg_unknown_replay_a',
          dispatchState: 'unknown',
          reason: 'Submission missing in new epoch'
        }
      },
      fingerprint: 'fp_ura'
    })

    const resumedA = await new OrchestrationMutationExecutor(mail.runtime).run(
      rpcRequestA,
      paramsA,
      (mutation) =>
        harness.call('orchestration.send', paramsA, {
          runtime: mail.runtime,
          orchestrationCaller: sessionCaller,
          orchestrationMutation: mutation?.identity,
          recordMutationReceipt: mutation?.recordReceipt,
          checkpointMutationReceipt: mutation?.checkpointReceipt,
          pendingMutationCheckpoint: mutation?.pendingCheckpoint,
          markMutationEffectPossible: mutation?.markEffectPossible,
          replayedMutationReceipt: mutation?.replayedReceipt
        }),
      'fp-cli-resumed-unknown',
      sessionCaller
    )

    expect(reassignSpyA).not.toHaveBeenCalled()
    expect(changedSpyA).toHaveBeenCalledWith([
      expect.objectContaining({ uid: committed.uid, ownerBotId: 'ranger' })
    ])
    expect(resumedA).toMatchObject({
      handover: {
        delivered: true,
        targetChatId: RANGER_CHAT,
        transferredItem: {
          number: committedNumber,
          uid: committed.uid,
          previousChatId: RANGER_THREAD,
          eventId: `e${committedEvent!.id}`
        }
      }
    })
    expect(resumedA).not.toMatchObject({ handover: { pending: true } })
    expect(resumedA).not.toMatchObject({ handover: { itemNotTransferred: expect.anything() } })
    expect(resumedA).not.toMatchObject({ handover: { itemTransferUncertain: expect.anything() } })
    storeSpyA.mockReturnValue(memoryBotItemsRemote(items))
    changedSpyA.mockClear()

    // Case B: no committed reassignment event exists; resumed replay returns dispatchState: 'unknown'.
    const unverified = items.add(
      {
        ownerBotId: 'ranger',
        chatId: RANGER_THREAD,
        source: { kind: 'home', title: 'Letter Revisions' },
        title: 'Unverified on unknown replay',
        status: 'working',
        links: []
      },
      rangerActor,
      2_000
    )
    const unverifiedNumber = items.get(unverified.uid)!.number
    const requestIdB = '77777777-2222-4333-8444-555555555555'
    const paramsB = {
      from: `orca_session_id:${RANGER_THREAD}`,
      to: 'bot:Ranger',
      chat: RANGER_CHAT,
      item: String(unverifiedNumber),
      type: 'handover' as const,
      subject: 'Unverified unknown replay'
    }
    const rpcRequestB = {
      id: requestIdB,
      authToken: 'test-auth-token',
      method: 'orchestration.send',
      orchestrationRequestId: requestIdB,
      params: paramsB
    }
    const invokeB = (
      mutation: Parameters<Parameters<OrchestrationMutationExecutor['run']>[2]>[0]
    ) =>
      harness.call('orchestration.send', paramsB, {
        runtime: mail.runtime,
        orchestrationCaller: sessionCaller,
        orchestrationMutation: mutation?.identity,
        recordMutationReceipt: mutation?.recordReceipt,
        checkpointMutationReceipt: mutation?.checkpointReceipt,
        pendingMutationCheckpoint: mutation?.pendingCheckpoint,
        markMutationEffectPossible: mutation?.markEffectPossible,
        replayedMutationReceipt: mutation?.replayedReceipt
      })

    sendToSessionMock.mockRejectedValueOnce(new Error('host stopped mid-send'))
    await expect(
      new OrchestrationMutationExecutor(mail.runtime).run(
        rpcRequestB,
        paramsB,
        invokeB,
        'fp-cli-resumed-unknown',
        sessionCaller
      )
    ).rejects.toMatchObject({ code: 'delivery_failed' })

    const baseRemoteB = memoryBotItemsRemote(items)
    const reassignSpyB = vi.fn(async () => {
      throw new Error('must not start a write reassign on resumed unknown acceptance')
    })
    const storeSpyB = vi.spyOn(mail.runtime.parts.bots.botItems, 'store').mockReturnValue({
      ...baseRemoteB,
      reassign: reassignSpyB
    })
    sendToSessionMock.mockResolvedValueOnce({
      sessionId: RANGER_CHAT,
      outcome: {
        kind: 'sent',
        clientMessageId: 'msg_unknown_replay_b',
        commandFingerprint: 'fp_urb',
        submission: {
          clientMessageId: 'msg_unknown_replay_b',
          dispatchState: 'unknown',
          reason: 'Submission missing in new epoch'
        }
      },
      fingerprint: 'fp_urb'
    })

    const resumedB = await new OrchestrationMutationExecutor(mail.runtime).run(
      rpcRequestB,
      paramsB,
      invokeB,
      'fp-cli-resumed-unknown',
      sessionCaller
    )

    expect(reassignSpyB).not.toHaveBeenCalled()
    expect(resumedB).toMatchObject({
      handover: {
        delivered: false,
        pending: true,
        targetChatId: RANGER_CHAT,
        itemTransferUncertain: {
          number: unverifiedNumber,
          uid: unverified.uid,
          code: 'delivery_acceptance_unknown'
        }
      },
      next: expect.stringContaining(`orca bot item show ${unverifiedNumber}`)
    })
    expect(resumedB).not.toMatchObject({ handover: { itemNotTransferred: expect.anything() } })
    expect(resumedB).not.toMatchObject({ handover: { transferredItem: expect.anything() } })
    if (
      resumedB &&
      typeof resumedB === 'object' &&
      'next' in resumedB &&
      typeof resumedB.next === 'string'
    ) {
      expect(resumedB.next).toContain(`orca agent read ${RANGER_CHAT}`)
      expect(resumedB.next).toMatch(/do not resend/i)
      expect(resumedB.next).toMatch(/blindly reassign/i)
    }
    expect(items.get(unverified.uid)?.chatId).toBe(RANGER_THREAD)

    // Subsequent replay must NOT trigger a write reassign or resend either.
    const replayedB = await new OrchestrationMutationExecutor(mail.runtime).run(
      rpcRequestB,
      paramsB,
      invokeB,
      'fp-cli-resumed-unknown',
      sessionCaller
    )
    expect(reassignSpyB).not.toHaveBeenCalled()
    expect(replayedB).toMatchObject({
      handover: {
        delivered: false,
        pending: true,
        itemTransferUncertain: { number: unverifiedNumber, code: 'delivery_acceptance_unknown' }
      },
      mutation: { requestId: requestIdB, replayed: true }
    })
    storeSpyB.mockReturnValue(memoryBotItemsRemote(items))

    // Case C: read-only event lookup fails with items_unavailable -> still reports itemTransferUncertain, never writes.
    const unreadable = items.add(
      {
        ownerBotId: 'ranger',
        chatId: RANGER_THREAD,
        source: { kind: 'home', title: 'Letter Revisions' },
        title: 'Unreadable on unknown replay',
        status: 'working',
        links: []
      },
      rangerActor,
      3_000
    )
    const unreadableNumber = items.get(unreadable.uid)!.number
    const requestIdC = '77777777-3333-4444-8555-666666666666'
    const paramsC = {
      from: `orca_session_id:${RANGER_THREAD}`,
      to: 'bot:Ranger',
      chat: RANGER_CHAT,
      item: String(unreadableNumber),
      type: 'handover' as const,
      subject: 'Unreadable unknown replay'
    }
    const rpcRequestC = {
      id: requestIdC,
      authToken: 'test-auth-token',
      method: 'orchestration.send',
      orchestrationRequestId: requestIdC,
      params: paramsC
    }
    const invokeC = (
      mutation: Parameters<Parameters<OrchestrationMutationExecutor['run']>[2]>[0]
    ) =>
      harness.call('orchestration.send', paramsC, {
        runtime: mail.runtime,
        orchestrationCaller: sessionCaller,
        orchestrationMutation: mutation?.identity,
        recordMutationReceipt: mutation?.recordReceipt,
        checkpointMutationReceipt: mutation?.checkpointReceipt,
        pendingMutationCheckpoint: mutation?.pendingCheckpoint,
        markMutationEffectPossible: mutation?.markEffectPossible,
        replayedMutationReceipt: mutation?.replayedReceipt
      })

    sendToSessionMock.mockRejectedValueOnce(new Error('host stopped mid-send'))
    await expect(
      new OrchestrationMutationExecutor(mail.runtime).run(
        rpcRequestC,
        paramsC,
        invokeC,
        'fp-cli-resumed-unknown',
        sessionCaller
      )
    ).rejects.toMatchObject({ code: 'delivery_failed' })

    const baseRemoteC = memoryBotItemsRemote(items)
    const reassignSpyC = vi.fn(async () => {
      throw new Error('must not start a write reassign when read-only lookup fails')
    })
    const storeSpyC = vi.spyOn(mail.runtime.parts.bots.botItems, 'store').mockReturnValue({
      ...baseRemoteC,
      reassign: reassignSpyC,
      eventsBefore: async () => {
        throw new BotItemError('items_unavailable', 'DB worker offline during read-only check')
      }
    })
    sendToSessionMock.mockResolvedValueOnce({
      sessionId: RANGER_CHAT,
      outcome: {
        kind: 'sent',
        clientMessageId: 'msg_unknown_replay_c',
        commandFingerprint: 'fp_urc',
        submission: {
          clientMessageId: 'msg_unknown_replay_c',
          dispatchState: 'unknown',
          reason: 'Submission missing in new epoch'
        }
      },
      fingerprint: 'fp_urc'
    })

    const resumedC = await new OrchestrationMutationExecutor(mail.runtime).run(
      rpcRequestC,
      paramsC,
      invokeC,
      'fp-cli-resumed-unknown',
      sessionCaller
    )
    expect(reassignSpyC).not.toHaveBeenCalled()
    expect(resumedC).toMatchObject({
      handover: {
        delivered: false,
        pending: true,
        itemTransferUncertain: {
          number: unreadableNumber,
          uid: unreadable.uid,
          code: 'items_unavailable'
        }
      }
    })
    expect(resumedC).not.toMatchObject({ handover: { itemNotTransferred: expect.anything() } })
    storeSpyC.mockReturnValue(memoryBotItemsRemote(items))
  })

  it('resumes a checkpointed pending handover across restart through OrchestrationMutationExecutor without creating a second chat', async () => {
    const rangerActor = { kind: 'bot', botId: 'ranger', chatId: RANGER_THREAD } as const
    const { uid } = items.add(
      {
        ownerBotId: 'ranger',
        chatId: RANGER_THREAD,
        source: { kind: 'home', title: 'Letter Revisions' },
        title: 'Checkpoint recovery item',
        status: 'working',
        links: []
      },
      rangerActor,
      1_000
    )
    const itemNumber = items.get(uid)!.number
    const requestId = '22222222-3333-4444-8555-666666666666'
    const params = {
      from: `orca_session_id:${RANGER_THREAD}`,
      to: 'bot:Ranger',
      chat: 'new',
      item: String(itemNumber),
      type: 'handover' as const,
      subject: 'Crash-safe new-chat handover',
      body: 'Resume cleanly after restart.'
    }
    const rpcRequest = {
      id: requestId,
      authToken: 'test-auth-token',
      method: 'orchestration.send',
      orchestrationRequestId: requestId,
      params
    }
    const sessionCaller = caller(RANGER_THREAD)

    // Attempt 1: process drops mid-send after checkpointing target + operationId.
    sendToSessionMock.mockRejectedValueOnce(new Error('host crashed mid-send'))
    const beforeRestartExecutor = new OrchestrationMutationExecutor(mail.runtime)
    await expect(
      beforeRestartExecutor.run(
        rpcRequest,
        params,
        (mutation) =>
          harness.call('orchestration.send', params, {
            runtime: mail.runtime,
            orchestrationCaller: sessionCaller,
            orchestrationMutation: mutation?.identity,
            recordMutationReceipt: mutation?.recordReceipt,
            checkpointMutationReceipt: mutation?.checkpointReceipt,
            pendingMutationCheckpoint: mutation?.pendingCheckpoint,
            markMutationEffectPossible: mutation?.markEffectPossible,
            replayedMutationReceipt: mutation?.replayedReceipt
          }),
        'fp-cli-restart',
        sessionCaller
      )
    ).rejects.toMatchObject({ code: 'delivery_failed' })

    expect(startBotSession).toHaveBeenCalledTimes(1)
    expect(closeBotSession).not.toHaveBeenCalled()
    expect(items.get(uid)?.chatId).toBe(RANGER_THREAD)

    // Attempt 2: fresh executor simulates a restarted host retrying the same mutationRequestId.
    const afterRestartExecutor = new OrchestrationMutationExecutor(mail.runtime)
    const resumed = await afterRestartExecutor.run(
      rpcRequest,
      params,
      (mutation) =>
        harness.call('orchestration.send', params, {
          runtime: mail.runtime,
          orchestrationCaller: sessionCaller,
          orchestrationMutation: mutation?.identity,
          recordMutationReceipt: mutation?.recordReceipt,
          checkpointMutationReceipt: mutation?.checkpointReceipt,
          pendingMutationCheckpoint: mutation?.pendingCheckpoint,
          markMutationEffectPossible: mutation?.markEffectPossible,
          replayedMutationReceipt: mutation?.replayedReceipt
        }),
      'fp-cli-restart',
      sessionCaller
    )

    expect(startBotSession).toHaveBeenCalledTimes(1)
    expect(sendToSessionMock).toHaveBeenCalledTimes(2)
    expect(sendToSessionMock.mock.calls[1]?.[1]).toBe(sendToSessionMock.mock.calls[0]?.[1])
    expect(sendToSessionMock.mock.calls[1]?.[2]).toBe(sendToSessionMock.mock.calls[0]?.[2])
    expect(sendToSessionMock.mock.calls[1]?.[3]).toEqual(sendToSessionMock.mock.calls[0]?.[3])
    expect(resumed).toMatchObject({
      handover: {
        delivered: true,
        createdChat: true,
        targetChatId: RANGER_NEW_CHAT,
        transferredItem: { number: itemNumber }
      }
    })
    expect(items.get(uid)?.chatId).toBe(RANGER_NEW_CHAT)

    // Attempt 3: completed receipt replays without re-sending.
    const replayed = await afterRestartExecutor.run(
      rpcRequest,
      params,
      () => {
        throw new Error('completed handover receipt should replay without invoking handler')
      },
      'fp-cli-restart',
      sessionCaller
    )
    expect(replayed).toMatchObject({
      handover: { delivered: true, targetChatId: RANGER_NEW_CHAT },
      mutation: { requestId, replayed: true }
    })
    expect(sendToSessionMock).toHaveBeenCalledTimes(2)
  })

  it('preserves a persisted handover checkpoint when a resumed attempt fails with bot_paused and completes recovery once unpaused', async () => {
    const requestId = '33333333-4444-4555-8666-777777777777'
    const params = {
      from: `orca_session_id:${RANGER_THREAD}`,
      to: 'bot:Ranger',
      chat: 'new',
      type: 'handover' as const,
      subject: 'Pause-safe checkpoint recovery',
      body: 'Keep original destination across pause.'
    }
    const rpcRequest = {
      id: requestId,
      authToken: 'test-auth-token',
      method: 'orchestration.send',
      orchestrationRequestId: requestId,
      params
    }
    const sessionCaller = caller(RANGER_THREAD)
    const invoke = (mutation: Parameters<Parameters<OrchestrationMutationExecutor['run']>[2]>[0]) =>
      harness.call('orchestration.send', params, {
        runtime: mail.runtime,
        orchestrationCaller: sessionCaller,
        orchestrationMutation: mutation?.identity,
        recordMutationReceipt: mutation?.recordReceipt,
        checkpointMutationReceipt: mutation?.checkpointReceipt,
        pendingMutationCheckpoint: mutation?.pendingCheckpoint,
        markMutationEffectPossible: mutation?.markEffectPossible,
        replayedMutationReceipt: mutation?.replayedReceipt
      })

    // 1. Attempt 1 saves pending checkpoint for RANGER_NEW_CHAT, then crashes mid-send.
    sendToSessionMock.mockRejectedValueOnce(new Error('host stopped mid-send'))
    await expect(
      new OrchestrationMutationExecutor(mail.runtime).run(
        rpcRequest,
        params,
        invoke,
        'fp-cli-pause',
        sessionCaller
      )
    ).rejects.toMatchObject({ code: 'delivery_failed' })
    expect(startBotSession).toHaveBeenCalledTimes(1)

    // 2. Bot is paused before restart recovery -> resumed retry fails with bot_paused (effectsApplied: false).
    mail.bots[0]!.paused = true
    await expect(
      new OrchestrationMutationExecutor(mail.runtime).run(
        rpcRequest,
        params,
        invoke,
        'fp-cli-pause',
        sessionCaller
      )
    ).rejects.toMatchObject({ code: 'bot_paused' })

    // Pending checkpoint row MUST still be preserved in SQLite!
    const pendingRow = mail.db.mutationReceipts.getMutationReceipt('fp-cli-pause', requestId)
    expect(pendingRow?.state).toBe('pending')
    expect(pendingRow?.receipt).toContain(RANGER_NEW_CHAT)

    // 3. Unpause and retry (replay-only request): recovers original chat & operationId without creating a second chat.
    mail.bots[0]!.paused = false
    const recovered = await new OrchestrationMutationExecutor(mail.runtime).run(
      { ...rpcRequest, orchestrationContractVersion: ORCHESTRATION_REPLAY_ONLY_CONTRACT_VERSION },
      params,
      invoke,
      'fp-cli-pause',
      sessionCaller
    )

    expect(startBotSession).toHaveBeenCalledTimes(1)
    expect(sendToSessionMock).toHaveBeenCalledTimes(2)
    expect(sendToSessionMock.mock.calls[1]?.[1]).toBe(RANGER_NEW_CHAT)
    expect(sendToSessionMock.mock.calls[1]?.[3]).toEqual(sendToSessionMock.mock.calls[0]?.[3])
    expect(recovered).toMatchObject({
      handover: {
        delivered: true,
        createdChat: true,
        targetChatId: RANGER_NEW_CHAT
      }
    })
  })

  it('recovers a committed item transfer across restart while rejecting an independent concurrent move to the target chat', async () => {
    const rangerActor = { kind: 'bot', botId: 'ranger', chatId: RANGER_THREAD } as const

    // Case A: crash after store.reassign commits to RANGER_CHAT, before completed mutation receipt persists.
    const committed = items.add(
      {
        ownerBotId: 'ranger',
        chatId: RANGER_THREAD,
        source: { kind: 'home', title: 'Letter Revisions' },
        title: 'Committed before crash',
        status: 'working',
        links: []
      },
      rangerActor,
      1_000
    )
    const committedNumber = items.get(committed.uid)!.number
    const requestId = '44444444-5555-4666-8777-888888888888'
    const params = {
      from: `orca_session_id:${RANGER_THREAD}`,
      to: 'bot:Ranger',
      chat: RANGER_CHAT,
      item: String(committedNumber),
      type: 'handover' as const,
      subject: 'Crash after reassign commit'
    }
    const rpcRequest = {
      id: requestId,
      authToken: 'test-auth-token',
      method: 'orchestration.send',
      orchestrationRequestId: requestId,
      params
    }
    const sessionCaller = caller(RANGER_THREAD)

    // Attempt 1: delivery and reassign succeed, then process crashes right before recordMutationReceipt persists.
    await expect(
      new OrchestrationMutationExecutor(mail.runtime).run(
        rpcRequest,
        params,
        (mutation) =>
          harness.call('orchestration.send', params, {
            runtime: mail.runtime,
            orchestrationCaller: sessionCaller,
            orchestrationMutation: mutation?.identity,
            recordMutationReceipt: () => {
              throw new Error('simulated crash before durable receipt commit')
            },
            checkpointMutationReceipt: mutation?.checkpointReceipt,
            pendingMutationCheckpoint: mutation?.pendingCheckpoint,
            markMutationEffectPossible: mutation?.markEffectPossible,
            replayedMutationReceipt: mutation?.replayedReceipt
          }),
        'fp-cli-item-crash',
        sessionCaller
      )
    ).rejects.toThrow(/simulated crash/)

    expect(items.get(committed.uid)?.chatId).toBe(RANGER_CHAT)
    const originalReassignEvent = items
      .events(committed.uid, 0, 20)
      .find((event) => event.kind === 'reassigned')
    expect(originalReassignEvent).toBeDefined()

    // Attempt 2: fresh executor resumes after restart and MUST recover transferredItem (NOT item_changed).
    const resumed = await new OrchestrationMutationExecutor(mail.runtime).run(
      rpcRequest,
      params,
      (mutation) =>
        harness.call('orchestration.send', params, {
          runtime: mail.runtime,
          orchestrationCaller: sessionCaller,
          orchestrationMutation: mutation?.identity,
          recordMutationReceipt: mutation?.recordReceipt,
          checkpointMutationReceipt: mutation?.checkpointReceipt,
          pendingMutationCheckpoint: mutation?.pendingCheckpoint,
          markMutationEffectPossible: mutation?.markEffectPossible,
          replayedMutationReceipt: mutation?.replayedReceipt
        }),
      'fp-cli-item-crash',
      sessionCaller
    )

    expect(resumed).toMatchObject({
      handover: {
        delivered: true,
        targetChatId: RANGER_CHAT,
        transferredItem: {
          number: committedNumber,
          uid: committed.uid,
          previousChatId: RANGER_THREAD,
          eventId: `e${originalReassignEvent!.id}`
        }
      }
    })
    expect(resumed).not.toMatchObject({ handover: { itemNotTransferred: expect.anything() } })
    expect(
      items.events(committed.uid, 0, 20).filter((event) => event.kind === 'reassigned')
    ).toHaveLength(1)

    // Case B: independent move directly to RANGER_CHAT during sendToSession must NOT be credited to this handover.
    const independent = items.add(
      {
        ownerBotId: 'ranger',
        chatId: RANGER_THREAD,
        source: { kind: 'home', title: 'Letter Revisions' },
        title: 'Independently moved to target chat',
        status: 'working',
        links: []
      },
      rangerActor,
      2_000
    )
    const independentNumber = items.get(independent.uid)!.number
    sendToSessionMock.mockImplementationOnce(async (_botId: string, sessionId: string) => {
      items.reassign(
        independent.uid,
        { kind: 'bot', botId: 'ranger', name: 'Ranger', chatId: RANGER_CHAT },
        rangerActor,
        {},
        3_000
      )
      return {
        sessionId,
        outcome: {
          kind: 'sent',
          clientMessageId: 'msg_indep_move',
          commandFingerprint: 'fp_im',
          submission: { clientMessageId: 'msg_indep_move', dispatchState: 'accepted' }
        },
        fingerprint: 'fp_im'
      }
    })

    const independentReceipt = await mail.sent(RANGER_THREAD, {
      to: 'bot:Ranger',
      chat: RANGER_CHAT,
      item: String(independentNumber),
      type: 'handover',
      subject: 'Independent move to same target'
    })
    expect(independentReceipt.handover).toMatchObject({
      delivered: true,
      targetChatId: RANGER_CHAT,
      itemNotTransferred: {
        number: independentNumber,
        uid: independent.uid,
        code: 'item_changed'
      }
    })
    expect(independentReceipt.handover.transferredItem).toBeUndefined()
  })

  it('preserves the delivery receipt and avoids overwriting when item is concurrently moved or closed during delivery', async () => {
    const rangerActor = { kind: 'bot', botId: 'ranger', chatId: RANGER_THREAD } as const
    const concurrentChat = '99999999-9999-4999-8999-999999999999'

    // (a) Item moved concurrently to another sibling chat while sendToSession is awaiting.
    const moved = items.add(
      {
        ownerBotId: 'ranger',
        chatId: RANGER_THREAD,
        source: { kind: 'home', title: 'Letter Revisions' },
        title: 'Concurrently moved item',
        status: 'working',
        links: []
      },
      rangerActor,
      1_000
    )
    const movedNumber = items.get(moved.uid)!.number
    sendToSessionMock.mockImplementationOnce(async (_botId: string, sessionId: string) => {
      items.reassign(
        moved.uid,
        { kind: 'bot', botId: 'ranger', name: 'Ranger', chatId: concurrentChat },
        rangerActor,
        {},
        2_000
      )
      return {
        sessionId,
        outcome: {
          kind: 'sent',
          clientMessageId: 'msg_concurrent_move',
          commandFingerprint: 'fp_cm',
          submission: { clientMessageId: 'msg_concurrent_move', dispatchState: 'accepted' }
        },
        fingerprint: 'fp_cm'
      }
    })

    const moveReceipt = await mail.sent(RANGER_THREAD, {
      to: 'bot:Ranger',
      chat: RANGER_CHAT,
      item: String(movedNumber),
      type: 'handover',
      subject: 'Concurrent move race'
    })
    expect(moveReceipt.handover).toMatchObject({
      delivered: true,
      targetChatId: RANGER_CHAT,
      clientMessageId: 'msg_concurrent_move',
      itemNotTransferred: {
        number: movedNumber,
        uid: moved.uid,
        code: 'item_changed'
      }
    })
    expect(moveReceipt.handover.transferredItem).toBeUndefined()
    // Committed move to concurrentChat MUST be preserved (never overwritten to RANGER_CHAT).
    expect(items.get(moved.uid)?.chatId).toBe(concurrentChat)

    // (b) Item closed concurrently during --chat new delivery preserves delivered new chat & receipt.
    const closedMidFlight = items.add(
      {
        ownerBotId: 'ranger',
        chatId: RANGER_THREAD,
        source: { kind: 'home', title: 'Letter Revisions' },
        title: 'Closed mid-handover item',
        status: 'working',
        links: []
      },
      rangerActor,
      3_000
    )
    const closedNumber = items.get(closedMidFlight.uid)!.number
    sendToSessionMock.mockImplementationOnce(async (_botId: string, sessionId: string) => {
      items.close(closedMidFlight.uid, 'done', 'Finished already', rangerActor, undefined, 4_000)
      return {
        sessionId,
        outcome: {
          kind: 'sent',
          clientMessageId: 'msg_closed_race',
          commandFingerprint: 'fp_cr',
          submission: { clientMessageId: 'msg_closed_race', dispatchState: 'accepted' }
        },
        fingerprint: 'fp_cr'
      }
    })

    const closeReceipt = await mail.sent(RANGER_THREAD, {
      to: 'bot:Ranger',
      chat: 'new',
      item: String(closedNumber),
      type: 'handover',
      subject: 'Closed during new chat handover'
    })
    expect(closeReceipt.handover).toMatchObject({
      delivered: true,
      createdChat: true,
      targetChatId: RANGER_NEW_CHAT,
      clientMessageId: 'msg_closed_race',
      itemNotTransferred: {
        number: closedNumber,
        uid: closedMidFlight.uid,
        code: 'item_closed'
      }
    })
    expect(closeReceipt.next).toMatch(/do not resend/i)
    expect(closeBotSession).not.toHaveBeenCalled()
    expect(items.get(closedMidFlight.uid)?.status).toBe('done')
  })

  it('describes headless bot-request reply rendering accurately across bot chats, project chats, terminals, and group rooms', () => {
    const baseRecord: BotRequestRecord = {
      fromBotId: 'ranger',
      fromBotName: 'Ranger',
      toBotId: 'ranger',
      toBotName: 'Ranger',
      purpose: 'handoff',
      depth: 1,
      askers: [...OWNER_ACTS_FOR],
      askedBy: [...OWNER_ACTS_FOR],
      request: 'Move this topic',
      conversation: null
    }

    // 1. Bot chat sender: folded on sending bot chat's request card, not rendered in receiving chat
    const botView = botRequestView(baseRecord, 'msg_1', `orca_session_id:${RANGER_THREAD}`)
    const botSentNext = botRequestSentNext(baseRecord)
    const botAnswer = botAnswerView(baseRecord, false)
    for (const copy of [botView.answerAppears, botSentNext, botAnswer.next]) {
      expect(copy).not.toContain('your owner sees this answer on its card')
    }
    expect(botView.answerAppears).toMatch(/folded/i)
    expect(botView.answerAppears).toMatch(/not rendered in this chat/i)
    expect(botSentNext).toMatch(/sending bot chat/i)
    expect(botSentNext).toMatch(/receiving chat/i)
    expect(botAnswer.next).toMatch(/sending bot chat/i)

    // 2. Group room request: reply renders on the member's room turn (must NOT say not rendered)
    const groupRecord: BotRequestRecord = {
      ...baseRecord,
      group: {
        id: 'grp-1',
        rootRequestId: 'req-1',
        rootSequence: 1,
        sourceSessionId: RANGER_THREAD,
        targetSessionId: RANGER_CHAT
      }
    }
    const groupHandoffView = botRequestView(
      groupRecord,
      'msg_2',
      `orca_session_id:${RANGER_THREAD}`
    )
    const groupQuestionView = botRequestView(
      { ...groupRecord, purpose: 'question' },
      'msg_3',
      `orca_session_id:${RANGER_THREAD}`
    )
    expect(groupHandoffView.answerAppears).toMatch(/group room/i)
    expect(groupHandoffView.answerAppears).not.toMatch(/not rendered/i)
    expect(groupQuestionView.answerAppears).toMatch(/group room/i)
    expect(groupQuestionView.answerAppears).not.toMatch(/not rendered/i)

    // 3. Project chat sender: reply appears separately (not folded into a bot-chat card)
    const nonBotRecord: BotRequestRecord = {
      ...baseRecord,
      fromBotId: null,
      fromBotName: null
    }
    const projectView = botRequestView(
      nonBotRecord,
      'msg_4',
      'orca_session_id:55555555-5555-4555-8555-555555555555'
    )
    expect(projectView.answerAppears).toMatch(/project chat/i)
    expect(projectView.answerAppears).toMatch(/separately/i)
    expect(projectView.answerAppears).not.toMatch(/folded/i)
    expect(projectView.answerAppears).toMatch(/not rendered in this chat/i)

    // 4. Terminal sender: no chat card at all
    const terminalView = botRequestView(nonBotRecord, 'msg_5', 'term_build_1')
    expect(terminalView.answerAppears).toMatch(/terminal/i)
    expect(terminalView.answerAppears).not.toMatch(/folded/i)
    expect(terminalView.answerAppears).toMatch(/not rendered in this chat/i)

    const nonBotSentNext = botRequestSentNext(nonBotRecord)
    const nonBotAnswer = botAnswerView(nonBotRecord, false)
    expect(nonBotSentNext).toMatch(/project chat/i)
    expect(nonBotSentNext).toMatch(/terminal/i)
    expect(nonBotAnswer.next).toMatch(/project chat/i)
    expect(nonBotAnswer.next).toMatch(/terminal/i)
  })
})
