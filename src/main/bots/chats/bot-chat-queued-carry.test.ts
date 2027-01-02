import { deliverToChat } from '../../external-conversations/external-conversation-chat-send'
import { requireSessionHandoffComplete } from '../workspaces/bot-home-replacement-finalization'
import { SqlJournalQueuedMessages } from '../../native-chat/agent-session-journal/store/journal-sql-queued-messages'
import { randomUUID } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../../shared/bot-types'
import type { AgentJournalMessageItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentMessageSource } from '../../../shared/agent-session/journal/agent-session-message-source'
import { readTestJournalItems } from '../../native-chat/agent-session-journal/chat-reads/journal-observation.test-support'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER,
  type QueuedMessageTestRig
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import {
  HOST_TEST_SESSION,
  hostTestAttachParams,
  hostTestMessage,
  hostTestOperationId
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { QUEUED_MESSAGE_HELD_DELIVERY_UNCONFIRMED } from '../../native-chat/agent-session-journal/queued-messages/queued-message-table'
import { structuredAgentSessionCompactBody } from '../../native-chat/agent-session-wire/operations/structured-agent-session-command-turn'
import { replyEventsOf } from '../../connector-cloud/connector-reply-outbox'
import { outcomeSentence } from '../../connector-cloud/connector-reply-outcome-sentence'
import { botChatSessions } from './bot-chat-session'
import { botHomeKey, withBotHome } from '../../../shared/bots/chats/bot-home-of'
import type { StructuredAgentRegistry } from '../../native-chat/agent-session-wire/providers/structured-agent-registry'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'

/** The real host, reading agent declarations from `agents` where the move asks for them. */
function withAgents(
  host: StructuredAgentSessionHost,
  agents: StructuredAgentRegistry
): StructuredAgentSessionHost {
  const view: StructuredAgentSessionHost = Object.create(host)
  Object.defineProperty(view, 'deps', { value: { ...host.deps, agents } })
  return view
}

const party = { address: 'term_worker', terminalHandle: 'term_worker', orcaSessionId: null }
const RESULT_SENDER: AgentMessageSource = {
  kind: 'agent',
  senders: [{ party, name: 'nightly run' }],
  orchestration: null
}
const MAIL: AgentMessageSource = {
  kind: 'agent',
  senders: [{ party, name: 'another bot' }],
  orchestration: { message: 'mail-notice', mailbox: 'term_bot', dispatchId: null, messages: [] }
}
const IMAGE = { type: 'image-ref', path: '/private-fixture/shot.png' } as const
const DM_DELIVERY = {
  account: 'acct-1',
  conversation: { source: 'slack', externalId: 'D123' },
  deliveryId: 'delivery-1'
}

function textOf(body: AgentJournalMessageItem): string {
  return body.blocks.map((block) => (block.type === 'text' ? block.text : '')).join('')
}

describe('replacing a chat carries its unsent queued messages', () => {
  let rig: QueuedMessageTestRig | undefined
  afterEach(async () => {
    await rig?.dispose()
    rig = undefined
  })

  async function setup(
    createChat?: (sessionId: string) => Promise<void>,
    newChatAgent: 'codex' | 'claude' = 'codex',
    agents?: StructuredAgentRegistry,
    dropUnreadMail = async () => {}
  ) {
    rig = await createQueuedMessageTestRig()
    const current = rig
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: replace reads only these fields.
    let bot = {
      id: 'bot-1',
      agent: 'codex',
      chatSessionId: HOST_TEST_SESSION,
      folderWorkspaceId: 'home'
    } as Bot
    const attach = async (sessionId: string) => {
      const attached = await current.host.attach(
        QUEUED_RIG_CALLER,
        hostTestAttachParams(null, {
          envelope: {
            sessionId,
            clientOperationId: hostTestOperationId(),
            expectedRuntimeFence: null,
            payloadFingerprint: ''
          },
          ...(newChatAgent === 'claude'
            ? ({
                provider: 'claude',
                agent: 'claude',
                providerHandle: { kind: 'claude', sessionId: randomUUID(), leafUuid: null },
                accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: '/private-fixture/claude' }
              } as const)
            : { providerHandle: { kind: 'codex', threadId: `thread-${sessionId}` } })
        })
      )
      expect(attached).toMatchObject({ ok: true })
    }
    const deps: Parameters<typeof botChatSessions>[0] = {
      bots: {
        list: () => [bot],
        setHome: async (_id, of, home) => {
          bot = {
            ...bot,
            ...withBotHome(bot, of, home),
            ...(home.handoff
              ? { homeHandoffs: { ...bot.homeHandoffs, [botHomeKey(of)]: home.handoff } }
              : {})
          }
          return bot
        }
      },
      host: async () => (agents ? withAgents(current.host, agents) : current.host),
      createChat: async (_bot, sessionId) => (createChat ?? attach)(sessionId),
      showTab: async () => {},
      closeChat: async (sessionId) => {
        await current.host.close(sessionId, 'user-close')
        // Someone opens the closed chat from its history and starts editing a card.
        const { queuedMessages } = (await current.host.conversation(sessionId)).journal
        const editing = await queuedMessages.get('editing')
        if (editing) {
          await queuedMessages.editLeases.acquire(
            { callerKey: 'phone', editId: 'edit-1' },
            { messageId: 'editing', fingerprint: editing.fingerprint }
          )
        }
        return { stopped: true }
      },
      moveRunChat: async () => {},
      dropUnreadMail
    }
    const chats = botChatSessions(deps)
    await current.workingSend()
    expect(await current.send('owner text', 'queue-if-active').result).toMatchObject({ ok: true })
    const { queuedMessages } = (await current.host.conversation(HOST_TEST_SESSION)).journal
    const message = (text: string) => hostTestMessage(text)
    await queuedMessages.insert({
      messageId: 'result',
      body: { ...message('run result'), from: RESULT_SENDER },
      unattended: true
    })
    await queuedMessages.insert({ messageId: 'mail', body: { ...message('mail'), from: MAIL } })
    await queuedMessages.insert({
      messageId: 'image',
      body: { ...message('look at this'), blocks: [...message('look at this').blocks, IMAGE] }
    })
    await queuedMessages.insert({
      messageId: 'dm',
      body: { ...message('slack dm'), connectorDelivery: DM_DELIVERY },
      unattended: false
    })
    await queuedMessages.insert({
      messageId: 'unconfirmed',
      body: message('maybe sent'),
      holdReason: QUEUED_MESSAGE_HELD_DELIVERY_UNCONFIRMED
    })
    await queuedMessages.insert({
      messageId: 'plan',
      body: message('plan it first'),
      options: { interactionMode: 'plan', model: 'gpt-fixture', effort: 'high' },
      deliveryMode: 'steer'
    })
    await queuedMessages.insert({ messageId: 'editing', body: message('editing') })
    return {
      chats,
      bot: () => bot,
      reopen: () => botChatSessions({ ...deps, bots: { ...deps.bots } })
    }
  }

  async function queuedTexts(sessionId: string) {
    const { journal } = await rig!.host.conversation(sessionId)
    return (await journal.queuedMessages.list())
      .filter((row) => row.state === 'waiting' || row.state === 'returned')
      .map((row) => row.body)
  }

  async function received(sessionId: string) {
    const { journal } = await rig!.host.conversation(sessionId)
    const sent = (await readTestJournalItems(journal)).flatMap(({ body }) =>
      body.kind === 'message' && body.role === 'user' ? [body] : []
    )
    return [...sent, ...(await queuedTexts(sessionId))]
  }

  it('moves them, in order with sender and images, out of the old chat', async () => {
    const { chats } = await setup()
    const { sessionId: next } = await chats.reset('bot-1', 'owner')
    expect(next).not.toBe(HOST_TEST_SESSION)
    const bodies = await received(next)
    expect(bodies.map(textOf)).toEqual([
      'owner text',
      'run result',
      'look at this',
      'maybe sent',
      'plan it first'
    ])
    expect(bodies[0].from).toBeUndefined()
    expect(bodies[1].from).toEqual(RESULT_SENDER)
    expect(bodies[2].blocks).toContainEqual(IMAGE)
    // Orchestration mail stays with the old chat's mailbox; a card being edited stays with its editor.
    expect((await queuedTexts(HOST_TEST_SESSION)).map(textOf)).toEqual(['mail', 'editing'])
  })

  it('tells a queued direct message it stopped instead of moving it', async () => {
    const { chats } = await setup()
    const { sessionId: next } = await chats.reset('bot-1', 'owner')
    expect((await received(next)).map(textOf)).not.toContain('slack dm')
    expect((await queuedTexts(HOST_TEST_SESSION)).map(textOf)).not.toContain('slack dm')
    const owed = await rig!.store.connectorReplies().readOwed(DM_DELIVERY.account, null, 10)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: readOwed returns only filled rows.
    const events = replyEventsOf(owed as Parameters<typeof replyEventsOf>[0])
    expect(events).toEqual([
      expect.objectContaining({
        conversation: expect.objectContaining({ externalId: 'D123' }),
        deliveryIds: [DM_DELIVERY.deliveryId],
        outcome: 'withdrawn'
      })
    ])
    expect(outcomeSentence(events[0].outcome, 'studio')).toBe('Stopped on studio.')
  })

  it('leaves a queued conversation command in the old chat instead of moving it', async () => {
    const { chats } = await setup()
    const { queuedMessages } = (await rig!.host.conversation(HOST_TEST_SESSION)).journal
    await queuedMessages.insert({
      messageId: 'compact',
      body: structuredAgentSessionCompactBody('focus on tests')
    })
    const { sessionId: next } = await chats.reset('bot-1', 'owner')
    expect((await received(next)).map(textOf)).not.toContain('/compact focus on tests')
    expect((await queuedTexts(HOST_TEST_SESSION)).map(textOf)).toContain('/compact focus on tests')
  })

  it('finishes a partial queue move on the same Home without admitting a card twice', async () => {
    const { chats, bot, reopen } = await setup()
    const failure = vi
      .spyOn(SqlJournalQueuedMessages.prototype, 'withdraw')
      .mockRejectedValueOnce(new Error('write failed'))
    const outcome = await chats.reset('bot-1', 'owner').finally(() => failure.mockRestore())
    expect(outcome.finalizationPending).toBe(true)
    const next = outcome.sessionId
    expect(await chats.ensure('bot-1', 'owner')).toBe(next)
    expect((await received(next)).map(textOf)).toEqual(['owner text'])
    expect((await queuedTexts(HOST_TEST_SESSION)).map(textOf)).toContain('owner text')
    await expect(
      deliverToChat(
        rig!.host,
        {
          source: 'slack',
          externalId: 'fixture-dm',
          sessionId: next,
          paneKey: 'fixture-pane',
          agent: 'codex',
          createdAt: 0,
          bot: { kind: 'bot-chat', botId: 'bot-1' }
        },
        {
          signal: new AbortController().signal,
          text: 'later connector message',
          assertDeliveryReady: (sessionId) => requireSessionHandoffComplete(bot(), sessionId)
        }
      )
    ).resolves.toEqual({ outcome: 'refused', reason: 'agent_not_reachable' })
    // A delivery finishes the pending handoff instead of failing until someone retries by hand.
    expect(await chats.sendToChat('bot-1', 'owner', 'later')).toMatchObject({ sessionId: next })
    expect((await received(next)).map(textOf)).toEqual([
      'owner text',
      'run result',
      'look at this',
      'maybe sent',
      'plan it first',
      'later'
    ])
    expect((await queuedTexts(HOST_TEST_SESSION)).map(textOf)).toEqual(['mail', 'editing'])
    const retry = () =>
      reopen().reset('bot-1', 'owner', undefined, {
        expectedHomeSessionId: next,
        resumeFinalization: true
      })
    expect(await Promise.all([retry(), retry()])).toEqual([
      { sessionId: next },
      { sessionId: next }
    ])
    expect(
      await chats.reset('bot-1', 'owner', undefined, {
        expectedHomeSessionId: next,
        resumeFinalization: true
      })
    ).toEqual({ sessionId: next })
  })

  it('keeps rejecting a send while the handoff keeps failing, and delivers once it heals', async () => {
    const dropUnreadMail = vi.fn(async () => {})
    dropUnreadMail.mockRejectedValue(new Error('mail unavailable'))
    const { chats } = await setup(undefined, 'codex', undefined, dropUnreadMail)
    const { sessionId: next } = await chats.reset('bot-1', 'owner')
    await expect(chats.sendToChat('bot-1', 'owner', 'later')).rejects.toThrow(
      'bot_home_finalization_pending'
    )
    dropUnreadMail.mockImplementation(async () => {})
    expect(await chats.sendToChat('bot-1', 'owner', 'later')).toMatchObject({ sessionId: next })
    expect((await received(next)).map(textOf)).toEqual([
      'owner text',
      'run result',
      'look at this',
      'maybe sent',
      'plan it first',
      'later'
    ])
    expect((await queuedTexts(HOST_TEST_SESSION)).map(textOf)).toEqual(['mail', 'editing'])
  })

  it('starts the requested new Home after finishing a pending handoff', async () => {
    const { chats, bot } = await setup()
    const failure = vi
      .spyOn(SqlJournalQueuedMessages.prototype, 'withdraw')
      .mockRejectedValueOnce(new Error('write failed'))
    const pending = await chats.reset('bot-1', 'owner').finally(() => failure.mockRestore())
    expect(pending.finalizationPending).toBe(true)
    const outcome = await chats.reset('bot-1', 'owner')
    const newer = outcome.sessionId
    expect(newer).not.toBe(pending.sessionId)
    expect(outcome).toEqual({ sessionId: newer })
    expect(bot().homeHandoffs!.owner).toMatchObject({ sessionId: newer, stage: 4 })
    expect((await received(newer)).map(textOf)).toEqual([
      'run result',
      'look at this',
      'maybe sent',
      'plan it first'
    ])
  })

  it('keeps uncopied cards in history when the replacement context was cleared', async () => {
    const dropUnreadMail = vi
      .fn(async () => {})
      .mockRejectedValueOnce(new Error('mail unavailable'))
    const { chats, reopen } = await setup(undefined, 'codex', undefined, dropUnreadMail)
    const fail = vi
      .spyOn(SqlJournalQueuedMessages.prototype, 'insert')
      .mockRejectedValueOnce(new Error('target write failed'))
    const result = await chats.reset('bot-1', 'owner').finally(() => fail.mockRestore())
    expect(result.finalizationPending).toBe(true)
    const store = rig!.host.deps.store
    const read = store.getConversation.bind(store)
    const boundary = vi.spyOn(store, 'getConversation').mockImplementation((id) => {
      const record = read(id)
      return record && id === result.sessionId
        ? {
            ...record,
            providerContextBoundary: { operationId: 'clear-home', afterFence: 0, clearedAt: 1 }
          }
        : record
    })
    try {
      const retry = () =>
        reopen().reset('bot-1', 'owner', undefined, {
          expectedHomeSessionId: result.sessionId,
          resumeFinalization: true
        })
      expect(await retry()).toEqual({
        sessionId: result.sessionId,
        finalizationPending: true,
        queueRetained: true
      })
      // An explicit new chat finishes the handoff (cards stay in the old chat) and starts the Home.
      const outcome = await reopen().reset('bot-1', 'owner')
      const newer = outcome.sessionId
      expect(newer).not.toBe(result.sessionId)
      expect(outcome).toEqual({ sessionId: newer, queueRetained: true })
      expect((await received(result.sessionId)).map(textOf)).toEqual([])
      expect((await queuedTexts(HOST_TEST_SESSION)).map(textOf)).toContain('owner text')
    } finally {
      boundary.mockRestore()
    }
  })

  it('returns the saved Home even when finalization fails after the queue moved', async () => {
    const dropUnreadMail = vi
      .fn(async () => {})
      .mockRejectedValueOnce(new Error('mail unavailable'))
    const { chats } = await setup(undefined, 'codex', undefined, dropUnreadMail)
    const { sessionId, finalizationPending } = await chats.reset('bot-1', 'owner')
    expect(finalizationPending).toBe(true)
    expect(await chats.ensure('bot-1', 'owner')).toBe(sessionId)
    expect((await queuedTexts(HOST_TEST_SESSION)).map(textOf)).toEqual(['mail', 'editing'])
    expect(
      await chats.reset('bot-1', 'owner', undefined, {
        expectedHomeSessionId: sessionId,
        resumeFinalization: true
      })
    ).toEqual({ sessionId })
    expect((await received(sessionId)).map(textOf)).toEqual([
      'owner text',
      'run result',
      'look at this',
      'maybe sent',
      'plan it first'
    ])
  })

  it('keeps them in the old chat when the new chat cannot be made', async () => {
    const { chats } = await setup(async () => {
      throw new Error('start failed')
    })
    await expect(chats.reset('bot-1', 'owner')).rejects.toThrow('start failed')
    expect((await queuedTexts(HOST_TEST_SESSION)).map(textOf)).toEqual([
      'owner text',
      'run result',
      'mail',
      'look at this',
      'slack dm',
      'maybe sent',
      'plan it first',
      'editing'
    ])
  })
})
