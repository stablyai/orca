import { afterEach, describe, expect, it, vi } from 'vitest'
import type * as BotChatSession from '../../../../../bots/chats/bot-chat-session'
import type { RpcContext } from '../../../core'
import { BotOfferAnswerParams } from '#shared/bots/requests/bot-offer-answers'
import { BOT_OFFER_ANSWER_METHOD } from './offer-answer'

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
        },
        listConversations: () => []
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

vi.mock(
  '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry',
  () => ({
    getStructuredAgentSessionHost: () => host
  })
)

// The real bot chat send, over the host above.
vi.mock('../../../../../bots/chats/bot-chat-session', async (actual) => {
  const real = await actual<typeof BotChatSession>()
  return {
    ...real,
    runtimeBotChats: (runtime: {
      parts: { bots: { records: BotChatSession.BotChatDependencies['bots'] } }
    }) =>
      real.botChatSessions({
        bots: runtime.parts.bots.records,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a send to an open Chat reads only these.
        host: async () => host as unknown as BotChatSession.BotChatHost,
        createChat: async () => {},
        showTab: async () => {},
        closeChat: async () => ({ stopped: true }),
        moveRunChat: async () => {},
        dropUnreadMail: async () => {}
      })
  }
})

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only these runtime fields.
const runtime = {
  parts: {
    bots: {
      records: {
        enabled: () => true,
        assertEnabled: () => {},
        list: () => [
          { id: 'b1', agent: 'claude', chatSessionId: 'chat-1', folderWorkspaceId: 'home-1' }
        ],
        setChatSession: async () => {}
      }
    },
    chatHost: { ensureStructuredAgentSessionHost: async () => host }
  }
} as unknown as RpcContext['runtime']

afterEach(() => {
  sends.length = 0
  faults.record = null
  faults.send = null
})

const answer = () =>
  BOT_OFFER_ANSWER_METHOD.handler(
    { botId: 'b1', sessionId: 'chat-1', text: 'Dismiss' },
    { caller: { kind: 'desktop' }, runtime }
  )

describe('bots.offer.answer', () => {
  it('still fails once the send may have reached the chat, so the card stays answered', async () => {
    faults.send = new Error('host socket closed')
    await expect(answer()).rejects.toThrow('host socket closed')
    expect(sends).toHaveLength(1)
  })

  it('queues a connector dismissal with its service, without accepting free-form context', async () => {
    const params = {
      botId: 'b1',
      sessionId: 'chat-1',
      text: 'Dismiss',
      dismissedConnector: 'github'
    }
    await BOT_OFFER_ANSWER_METHOD.handler(BotOfferAnswerParams.parse(params), {
      caller: { kind: 'desktop' },
      runtime
    })
    expect(sends).toMatchObject([
      {
        envelope: { sessionId: 'chat-1' },
        delivery: 'queue-if-active',
        body: {
          blocks: [{ type: 'text', text: 'The user dismissed the GitHub connection offer.' }]
        }
      }
    ])
    expect(
      BotOfferAnswerParams.safeParse({ ...params, dismissedConnector: 'Accept' }).success
    ).toBe(false)
  })

  it('lets a teammate decline in a chat of the shared agent, and refuses any non-decline answer', async () => {
    const teammate: RpcContext = {
      caller: { kind: 'desktop' },
      callerScope: { kind: 'bot-share', botId: 'b1', accountId: 'acct-mate', workspaceTier: true },
      runtime
    }
    await expect(
      BOT_OFFER_ANSWER_METHOD.handler(
        { botId: 'b1', sessionId: 'chat-1', text: 'Dismiss' },
        teammate
      )
    ).resolves.toEqual({ sent: true })
    expect(sends).toHaveLength(1)
    expect(sends[0]?.body.blocks).toEqual([{ type: 'text', text: 'Dismiss' }])

    for (const text of ['Create bot', 'Accept', 'Import 1 item']) {
      await expect(
        BOT_OFFER_ANSWER_METHOD.handler({ botId: 'b1', sessionId: 'chat-1', text }, teammate)
      ).rejects.toThrow('Only the owner can accept offer cards.')
    }
    await expect(
      BOT_OFFER_ANSWER_METHOD.handler({ botId: 'b1', text: 'Dismiss' }, teammate)
    ).rejects.toThrow('Missing chat session.')
    expect(sends).toHaveLength(1)

    // The owner can still send any card answer.
    await expect(
      BOT_OFFER_ANSWER_METHOD.handler(
        { botId: 'b1', sessionId: 'chat-1', text: 'Import 1 item' },
        { caller: { kind: 'desktop' }, runtime }
      )
    ).resolves.toEqual({ sent: true })
    expect(sends).toHaveLength(2)
  })
})
