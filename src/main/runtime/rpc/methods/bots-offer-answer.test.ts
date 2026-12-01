import { afterEach, describe, expect, it, vi } from 'vitest'
import { agentSessionRefusalError } from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import type { Bot } from '../../../../shared/bot-types'
import { agentJournalSubmissionKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { botCreateOfferCardId } from '../../../../shared/bots/bot-proposal'
import { applyBotUpdates, type BotHostUpdates } from '../../../../shared/rpc-contract/bots-params'
import type * as BotChatSession from '../../../bots/bot-chat-session'
import type { RpcContext } from '../core'
import { BOT_OFFER_ANSWER_METHOD } from './bots-offer-answer'

type Send = {
  envelope: { sessionId: string }
  delivery?: string
  personsMessage?: boolean
  body: { origin?: string; blocks: { text: string }[] }
}

// A host whose agent is mid-turn: it holds every queued send as a card behind that turn.
const { host, sends, faults } = vi.hoisted(() => {
  const sends: Send[] = []
  const faults: { record: Error | null; send: Error | null } = { record: null, send: null }
  const host = {
    deps: {
      store: {
        getConversation: (sessionId: string) => ({
          sessionId,
          provider: 'claude',
          location: { workspaceId: 'folder:home-1' }
        }),
        requireWritableRecord: () => {
          if (faults.record) {
            throw faults.record
          }
          return { lease: { runtimeFence: 1 } }
        }
      }
    },
    send: async (_caller: unknown, input: Send) => {
      sends.push(input)
      if (faults.send) {
        throw faults.send
      }
      return { ok: true, value: { clientMessageId: 'm1', queued: {} } }
    },
    waitForSendSettlement: async () => undefined
  }
  return { host, sends, faults }
})

vi.mock('../../../native-chat/agent-session-wire/host/structured-agent-session-registry', () => ({
  getStructuredAgentSessionHost: () => host
}))

// The real bot chat send, over the host above.
vi.mock('../../../bots/bot-chat-session', async (actual) => {
  const real = await actual<typeof BotChatSession>()
  return {
    ...real,
    runtimeBotChats: (runtime: { bots: BotChatSession.BotChatDependencies['bots'] }) =>
      real.botChatSessions({
        bots: runtime.bots,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a send to an open Chat reads only these.
        host: async () => host as unknown as BotChatSession.BotChatHost,
        createChat: async () => {},
        showTab: async () => {},
        closeChat: async () => ({ stopped: true }),
        dropUnreadMail: async () => {}
      })
  }
})

function makeBot(): Bot {
  return {
    id: 'b1',
    name: 'Home',
    hostId: 'local',
    folder: 'home',
    folderWorkspaceId: 'home-1',
    agent: 'claude',
    avatar: null,
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    chatSessionId: 'chat-1',
    createdAt: 1,
    updatedAt: 1
  }
}

let botRecord: Bot = makeBot()

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only these runtime fields.
const runtime = {
  bots: {
    enabled: () => true,
    assertEnabled: () => {},
    list: () => [botRecord],
    setChatSession: async () => {},
    update: async (
      botId: string,
      edit: BotHostUpdates | ((current: Bot) => BotHostUpdates | null)
    ) => {
      if (botId !== botRecord.id) {
        throw new Error('bot_not_found')
      }
      const updates = typeof edit === 'function' ? edit(botRecord) : edit
      if (updates === null) {
        return botRecord
      }
      botRecord = applyBotUpdates(botRecord, updates)
      return botRecord
    }
  },
  ensureStructuredAgentSessionHost: async () => host
} as unknown as RpcContext['runtime']

afterEach(() => {
  sends.length = 0
  faults.record = null
  faults.send = null
  botRecord = makeBot()
})

const answer = () =>
  BOT_OFFER_ANSWER_METHOD.handler(
    { botId: 'b1', sessionId: 'chat-1', text: 'Dismiss' },
    { caller: { kind: 'desktop' }, runtime }
  )

describe('bots.offer.answer', () => {
  it('waits behind the running turn as a card answer, never steering it as the owner', async () => {
    // The owner's follow-up setting lives in their client; the host path never reads it.
    await expect(answer()).resolves.toEqual({ sent: true })

    expect(sends).toHaveLength(1)
    expect(sends[0]).toMatchObject({
      envelope: { sessionId: 'chat-1' },
      delivery: 'queue-if-active',
      body: { origin: 'card-answer', blocks: [{ type: 'text', text: 'Dismiss' }] }
    })
    expect(sends[0]).not.toHaveProperty('personsMessage')
  })

  it('answers not sent when the chat record refuses before the send, so the card can be pressed again', async () => {
    faults.record = agentSessionRefusalError('agent_session_identity_required', {
      reason: 'recordMissing'
    })
    await expect(answer()).resolves.toEqual({ sent: false })
    expect(sends).toHaveLength(0)
  })

  it('still fails once the send may have reached the chat, so the card stays answered', async () => {
    faults.send = new Error('host socket closed')
    await expect(answer()).rejects.toThrow('host socket closed')
    expect(sends).toHaveLength(1)
  })

  it('atomically claims and delivers Dismiss in one RPC so a lost reply never strands the offer with zero sends', async () => {
    const cardId = agentJournalSubmissionKey(botCreateOfferCardId('offer-atomic-1'))
    const first = await BOT_OFFER_ANSWER_METHOD.handler(
      {
        botId: 'b1',
        sessionId: 'chat-1',
        text: 'Dismiss',
        offerAnswer: { cardId, dismissed: true, claim: true }
      },
      { caller: { kind: 'desktop' }, runtime }
    )
    expect(first).toMatchObject({ sent: true })
    expect(sends).toHaveLength(1)
    expect(botRecord.offerAnswers).toEqual([{ cardId, dismissed: true }])

    // Even if the client missed the reply and retried, the host sends zero duplicates and returns the authoritative bot.
    const retry = await BOT_OFFER_ANSWER_METHOD.handler(
      {
        botId: 'b1',
        sessionId: 'chat-1',
        text: 'Dismiss',
        offerAnswer: { cardId, dismissed: true, claim: true }
      },
      { caller: { kind: 'desktop' }, runtime }
    )
    expect(retry).toEqual({ sent: false, alreadyAnswered: true, bot: botRecord })
    expect(sends).toHaveLength(1)
  })

  it('releases the claim in-process when the chat refuses before sending, leaving the offer open', async () => {
    const cardId = agentJournalSubmissionKey(botCreateOfferCardId('offer-atomic-2'))
    faults.record = agentSessionRefusalError('agent_session_identity_required', {
      reason: 'recordMissing'
    })
    const refused = await BOT_OFFER_ANSWER_METHOD.handler(
      {
        botId: 'b1',
        sessionId: 'chat-1',
        text: 'Dismiss',
        offerAnswer: { cardId, dismissed: true, claim: true }
      },
      { caller: { kind: 'desktop' }, runtime }
    )
    expect(refused).toMatchObject({ sent: false })
    expect(sends).toHaveLength(0)
    expect(botRecord.offerAnswers).toEqual([{ cardId }])

    // Once the chat is writable, retrying delivers Dismiss once.
    faults.record = null
    const ok = await BOT_OFFER_ANSWER_METHOD.handler(
      {
        botId: 'b1',
        sessionId: 'chat-1',
        text: 'Dismiss',
        offerAnswer: { cardId, dismissed: true, claim: true }
      },
      { caller: { kind: 'desktop' }, runtime }
    )
    expect(ok).toMatchObject({ sent: true })
    expect(sends).toHaveLength(1)
    expect(botRecord.offerAnswers).toEqual([{ cardId, dismissed: true }])
  })

  it('refuses a stale atomic dismiss once the create offer was already accepted, sending zero messages', async () => {
    const cardId = agentJournalSubmissionKey(botCreateOfferCardId('offer-accepted-1'))
    botRecord = { ...botRecord, acceptedOffers: [{ offerId: 'offer-accepted-1', botId: 'b2' }] }
    const result = await BOT_OFFER_ANSWER_METHOD.handler(
      {
        botId: 'b1',
        sessionId: 'chat-1',
        text: 'Dismiss',
        offerAnswer: { cardId, dismissed: true, claim: true }
      },
      { caller: { kind: 'desktop' }, runtime }
    )
    expect(result).toEqual({ sent: false, alreadyAnswered: true, bot: botRecord })
    expect(sends).toHaveLength(0)
  })
})
