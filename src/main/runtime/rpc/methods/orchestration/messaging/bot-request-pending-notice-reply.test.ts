import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'
import {
  DOCS_CHAT,
  RANGER_THREAD,
  WORKER,
  dispatchWorker,
  serveLiveChats,
  setupBotMail
} from './bot-recipient.test-fixture'
import { tellSenderHeld, tellSenderNotStarted } from './bot-request-sender-notice'
import { replyFollowUp, chatReader } from './reply-follow-up'
import { testOrcaSessionId } from '../../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { setStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { OrchestrationStructuredMailboxPointerDelivery } from '../../../../orchestration/mailbox/structured-pointer/structured-mailbox-pointer-delivery'
import { orchestrationMailNotice } from '../../../../../../shared/agent-session/journal/agent-session-message-source'
import { storePulledPeerReply } from '../../../../orchestration/federation/peer-mail/peer-reply-store'
import { PeerMailRelayPayload } from '../../../../../../shared/rpc-contract/orchestration/orchestration-peer-mail-params'

// The pending notice's advice must start the failed chat's turn when its sender follows it, from
// whichever mailbox Orca's own routing delivered the notice to.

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

const docsChat = `orca_session_id:${DOCS_CHAT}`
const harness = createOrchestrationRpcHarness()
let mail: ReturnType<typeof setupBotMail>

beforeEach(() => {
  mail = setupBotMail(harness)
  serveLiveChats()
})
afterEach(() => {
  setStructuredAgentSessionHost(null)
  vi.restoreAllMocks()
  harness.cleanup()
})

/** `sender` asks Docs, Docs's chat never starts for it, and the notice goes where Orca routes it. */
async function notStartedNotice(sender: string) {
  const asked = await mail.sent(sender, { to: 'bot:Docs', type: 'question', body: 'b' })
  const request = mail.db.getMessageById(asked.message.id)!
  expect(request.to_handle).toBe(docsChat)
  mail.db.reserveStructuredMailSend({
    mailbox_handle: docsChat,
    message_id: request.id,
    session_id: DOCS_CHAT,
    operation_id: 'op-1',
    minted_at_ms: 1
  })
  expect(
    tellSenderNotStarted(
      mail.runtime,
      mail.db,
      request,
      { sessionId: DOCS_CHAT, operationId: 'op-1' },
      { card: false }
    )
  ).toBe('told')
  const row = mail.db.db
    .prepare('SELECT id FROM messages WHERE from_handle = ? AND id != ?')
    .get(docsChat, request.id)
  const notice = mail.db.getMessageById(row && 'id' in row ? String(row.id) : '')!
  expect(notice.body).toContain('reply to this message')
  return { request, notice }
}

/** The sender follows the notice: its banner offers a reply, and the reply wakes Docs's chat. */
async function replyPromptsDocs(
  sender: string,
  request: { id: string },
  notice: { id: string; to_handle: string }
) {
  const noticeId = notice.id
  const reader = chatReader(mail.db, sender)
  expect(replyFollowUp(mail.runtime, mail.db, mail.db.getMessageById(noticeId)!, reader)).toBe(
    undefined
  )
  vi.mocked(mail.runtime.notifyMessageArrived).mockClear()
  await mail.reply(sender, { id: noticeId, body: 'still need this' })

  const prompt = mail.db.getAllMessagesForHandle(docsChat).find((m) => m.body === 'still need this')
  // Sent from the mailbox the notice reached, as any reply is.
  expect(prompt?.from_handle).toBe(notice.to_handle)
  expect(mail.runtime.notifyMessageArrived).toHaveBeenCalledWith(docsChat, prompt!.type)
  // The request stays open and unread, so that turn hands it over.
  expect(mail.db.getMessageById(request.id)?.read).toBe(0)
  expect(mail.db.getBotRequestOutcome(request.id)).toBeNull()
}

it('a chat replies to the notice in its own mailbox', async () => {
  const { request, notice } = await notStartedNotice(RANGER_THREAD)
  expect(notice.to_handle).toBe(`orca_session_id:${RANGER_THREAD}`)
  await replyPromptsDocs(RANGER_THREAD, request, notice)
})

it('a chat coordinating a Run replies to the notice in its Run mailbox', async () => {
  const run = mail.db.createRun({
    objective: 'Ranger run',
    coordinatorHandle: null,
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: testOrcaSessionId(RANGER_THREAD)
  })
  const { request, notice } = await notStartedNotice(RANGER_THREAD)
  expect(notice.to_handle).toBe(`run:${run.id}`)
  await replyPromptsDocs(RANGER_THREAD, request, notice)
})

it('a worker replies to the notice in its Dispatch mailbox', async () => {
  const dispatch = dispatchWorker(mail.db)
  const { request, notice } = await notStartedNotice(WORKER)
  expect(notice.to_handle).toBe(`dispatch:${dispatch.id}`)
  await replyPromptsDocs(WORKER, request, notice)
})

function idleRangerDelivery() {
  const rangerMailbox = `orca_session_id:${RANGER_THREAD}`
  const delivered: string[][] = []
  const delivery = new OrchestrationStructuredMailboxPointerDelivery({
    getDb: () => mail.db,
    getMessageWaiters: () => undefined,
    resolveStructuredTarget: (handle) =>
      handle === rangerMailbox ? { sessionId: RANGER_THREAD, dispatchId: null } : null,
    mailboxEnded: () => false,
    unresolvedCustody: () => 'elsewhere',
    getCliCommand: () => 'orca',
    senderSnapshot: () => ({ name: 'Docs', agent: null }),
    host: {
      send: async (input) => {
        delivered.push(
          orchestrationMailNotice(input.body.from)?.messages.map(({ messageId }) => messageId) ?? []
        )
        input.admitted?.()
        return { kind: 'sent', state: 'accepted' }
      },
      observe: async () => ({ kind: 'accepted' }),
      wakeQueue: () => undefined,
      withdraw: async () => ({ kind: 'accepted' }),
      idle: async () => true,
      canJoinTurn: async () => false,
      currentFence: () => 1,
      watchJournal: () => () => {}
    }
  })
  return { rangerMailbox, delivered, delivery }
}

it('tellSenderNotStarted and tellSenderHeld wake an idle asking chat immediately without parking', async () => {
  const { rangerMailbox, delivered, delivery } = idleRangerDelivery()

  const { notice: notStarted } = await notStartedNotice(RANGER_THREAD)
  expect(notStarted.priority).toBe('high')
  await new Promise<void>((resolve) => delivery.deliverForHandle(rangerMailbox, undefined, resolve))
  expect(delivered).toEqual([[notStarted.id]])

  const secondAsked = await mail.sent(RANGER_THREAD, {
    to: 'bot:Docs',
    type: 'question',
    body: 'second question'
  })
  const secondRequest = mail.db.getMessageById(secondAsked.message.id)!
  expect(tellSenderHeld(mail.runtime, mail.db, secondRequest)).toBe('told')
  const heldRow = mail.db.db
    .prepare(
      'SELECT id FROM messages WHERE to_handle = ? AND id != ? ORDER BY sequence DESC LIMIT 1'
    )
    .get(rangerMailbox, notStarted.id)
  const heldNotice = mail.db.getMessageById(heldRow && 'id' in heldRow ? String(heldRow.id) : '')!
  expect(heldNotice.priority).toBe('high')
  await new Promise<void>((resolve) => delivery.deliverForHandle(rangerMailbox, undefined, resolve))
  expect(delivered).toEqual([[notStarted.id], [heldNotice.id]])
})

it('pulled paired tellSenderNotStarted and tellSenderHeld wake an idle opener chat even from an older peer', async () => {
  const { rangerMailbox, delivered, delivery } = idleRangerDelivery()
  const home = mail.db.openHomePeerMailConversation({
    environmentId: 'env_peer',
    peerFingerprint: 'fp_peer',
    localParty: rangerMailbox,
    localPaneKey: null
  })
  const peerConv = 'peerconv_remote_pending'
  const ask = async (body: string) => {
    const asked = await mail.sent(RANGER_THREAD, { to: 'bot:Docs', type: 'question', body })
    const request = mail.db.getMessageById(asked.message.id)!
    mail.db.linkPeerMailMessage({
      conversationId: peerConv,
      peerFingerprint: 'fp_peer',
      messageId: request.id,
      senderLabel: 'Ranger on Opener'
    })
    return request
  }

  const req1 = await ask('first paired question')
  mail.db.reserveStructuredMailSend({
    mailbox_handle: docsChat,
    message_id: req1.id,
    session_id: DOCS_CHAT,
    operation_id: 'op-p1',
    minted_at_ms: 1
  })
  expect(
    tellSenderNotStarted(
      mail.runtime,
      mail.db,
      req1,
      { sessionId: DOCS_CHAT, operationId: 'op-p1' },
      { card: false }
    )
  ).toBe('told')
  const req2 = await ask('second paired question')
  expect(tellSenderHeld(mail.runtime, mail.db, req2)).toBe('told')

  const relayed = mail.db.listFederationRelay({
    dispatchId: peerConv,
    direction: 'to_home',
    afterSequence: 0
  })
  expect(relayed).toHaveLength(2)
  const first = PeerMailRelayPayload.parse(JSON.parse(relayed[0]!.payload))
  const second = PeerMailRelayPayload.parse(JSON.parse(relayed[1]!.payload))
  expect(first.priority).toBe('high')
  expect(second.priority).toBe('high')

  // First notice keeps wire priority (new peer -> new host); second omits it (older peer -> new host).
  const { priority: _omitted, ...legacyPayload } = second
  const stored1 = storePulledPeerReply(mail.runtime, mail.db, 'env_peer', {
    conversationId: home.conversation_id,
    messageId: relayed[0]!.message_id,
    payload: relayed[0]!.payload
  })
  const stored2 = storePulledPeerReply(mail.runtime, mail.db, 'env_peer', {
    conversationId: home.conversation_id,
    messageId: relayed[1]!.message_id,
    payload: JSON.stringify(legacyPayload)
  })
  expect(stored1?.priority).toBe('high')
  expect(stored2?.priority).toBe('high')
  await new Promise<void>((resolve) => delivery.deliverForHandle(rangerMailbox, undefined, resolve))
  expect(delivered).toEqual([[stored1!.id, stored2!.id]])
})
