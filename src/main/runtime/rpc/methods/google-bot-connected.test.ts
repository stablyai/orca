import { beforeEach, describe, expect, it, vi } from 'vitest'
import type * as BotChatSession from '../../../bots/bot-chat-session'
import type { RpcCallerIdentity } from '../callers/rpc-caller-identity'
import { agentSessionRefusalError } from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import { InvalidArgumentError, type RpcContext } from '../core'
import { GOOGLE_METHODS } from './google'

type Send = { envelope: { sessionId: string }; body: { blocks: { text: string }[] } }

// Chats in b1's home, and one in another bot's home.
const { host, sends, state } = vi.hoisted(() => {
  const sends: Send[] = []
  const state: {
    defaultAccount: string | null
    /** Google on this computer: missing on an older build, failing to load, or its saved accounts unreadable. */
    google: 'ready' | 'missing' | 'unloadable' | 'unreadable'
    /** Why the chat record refuses before any send, or why the send itself fails. */
    record: Error | null
    send: Error | null
    /** The accounts b1 may use; undefined is every account. */
    botAccounts: string[] | undefined
  } = {
    defaultAccount: 'main@example.com',
    google: 'ready',
    record: null,
    send: null,
    botAccounts: undefined
  }
  const host = {
    deps: {
      store: {
        getConversation: (sessionId: string) => ({
          sessionId,
          provider: 'claude',
          location: {
            workspaceId: sessionId === 'other-bot-chat' ? 'folder:home-2' : 'folder:home-1'
          }
        }),
        // No chat here was /cleared: each is its own root.
        listConversations: () => [],
        requireWritableRecord: () => {
          if (state.record) {
            throw state.record
          }
          return { lease: { runtimeFence: 1 } }
        }
      }
    },
    send: async (_caller: unknown, input: Send) => {
      sends.push(input)
      if (state.send) {
        throw state.send
      }
      return { ok: true, value: { clientMessageId: 'm1', queued: {} } }
    },
    waitForSendSettlement: async () => undefined
  }
  return { host, sends, state }
})

vi.mock('../../../google/google-connect-slot', () => ({
  resolveGoogleConnect: async () => {
    if (state.google === 'unloadable') {
      throw new Error('Cannot find module google-connect')
    }
    return state.google === 'missing'
      ? null
      : {
          accounts: async () => {
            if (state.google === 'unreadable') {
              throw new Error('EACCES: google accounts')
            }
            return [{ email: 'main@example.com' }, { email: 'work@example.com' }]
          },
          defaultAccount: async () => state.defaultAccount
        }
  }
}))

vi.mock('../../../native-chat/agent-session-wire/host/structured-agent-session-registry', () => ({
  getStructuredAgentSessionHost: () => host
}))

// The real bot chat send, over a host that records the turn it is handed.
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
        moveRunChat: async () => {},
        dropUnreadMail: async () => {}
      })
  }
})

const method = GOOGLE_METHODS.find((entry) => entry.name === 'google.bot.connected')!
const caller: RpcCallerIdentity = { kind: 'desktop' }
const bots = {
  enabled: () => true,
  assertEnabled: () => {},
  list: () => [
    {
      id: 'b1',
      agent: 'claude',
      chatSessionId: 'chat-1',
      folderWorkspaceId: 'home-1',
      google: true,
      googleAccounts: state.botAccounts
    },
    { id: 'b2', agent: 'claude', chatSessionId: 'other-bot-chat', folderWorkspaceId: 'home-2' }
  ],
  setHome: async () => {}
}
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only these runtime fields.
const runtime = {
  bots,
  ensureStructuredAgentSessionHost: async () => host
} as unknown as RpcContext['runtime']

function connected(account: string, sessionId?: string) {
  return method.handler(
    { botId: 'b1', account, ...(sessionId ? { sessionId } : {}) },
    {
      caller,
      runtime
    }
  )
}

const text = (input: Send) => input.body.blocks[0]?.text

describe('google.bot.connected', () => {
  beforeEach(() => {
    sends.length = 0
    state.defaultAccount = 'main@example.com'
    state.google = 'ready'
    state.record = null
    state.send = null
    state.botAccounts = undefined
  })

  it("names the default only when the bot can use it, matching the owner's card", async () => {
    state.botAccounts = ['work@example.com']
    await connected('work@example.com')
    expect(sends.map(text)).toEqual(['Connected Google account work@example.com.'])
  })

  it("tells the bot the account as a hidden card answer, never as the owner's message", async () => {
    await connected('work@example.com')
    state.defaultAccount = 'work@example.com'
    await connected('work@example.com')

    expect(sends).toHaveLength(2)
    for (const input of sends) {
      expect(input).not.toHaveProperty('personsMessage')
    }
    expect(sends.map((input) => input.body)).toEqual([
      expect.objectContaining({
        role: 'user',
        origin: 'card-answer',
        blocks: [
          {
            type: 'text',
            text: 'Connected Google account work@example.com (the default stays main@example.com).'
          }
        ]
      }),
      expect.objectContaining({
        origin: 'card-answer',
        blocks: [
          { type: 'text', text: 'Connected Google account work@example.com (now the default).' }
        ]
      })
    ])
  })

  it("answers in the chat the card sits in, and only in that bot's own chats", async () => {
    await connected('work@example.com', 'side-chat')
    expect(sends.map((input) => [input.envelope.sessionId, text(input)])).toEqual([
      [
        'side-chat',
        'Connected Google account work@example.com (the default stays main@example.com).'
      ]
    ])
    expect(sends[0]?.body).toMatchObject({ origin: 'card-answer' })

    await expect(connected('work@example.com', 'other-bot-chat')).rejects.toThrow(
      "That chat isn't one of this bot's."
    )
    expect(sends).toHaveLength(1)
  })

  // The card gives its claim back on a refusal (an invalid_argument, or sent: false) and keeps it on a throw.
  it('refuses before sending when Google is missing on this computer, keeping why', async () => {
    state.google = 'missing'
    const refused = connected('work@example.com')
    await expect(refused).rejects.toBeInstanceOf(InvalidArgumentError)
    await expect(refused).rejects.toThrow('Google is not available on this computer.')
    expect(sends).toHaveLength(0)
  })

  it("answers not sent when Google won't load, the accounts can't be read or the chat record refuses", async () => {
    state.google = 'unloadable'
    await expect(connected('work@example.com')).resolves.toEqual({ sent: false })
    state.google = 'unreadable'
    await expect(connected('work@example.com')).resolves.toEqual({ sent: false })
    state.google = 'ready'
    state.record = agentSessionRefusalError('execution_owner_reconciling', {
      reason: 'recordUnreadable'
    })
    await expect(connected('work@example.com')).resolves.toEqual({ sent: false })
    expect(sends).toHaveLength(0)
  })

  it('still refuses an account that is not connected, with its message', async () => {
    const refused = connected('stranger@example.com')
    await expect(refused).rejects.toBeInstanceOf(InvalidArgumentError)
    await expect(refused).rejects.toThrow("stranger@example.com isn't connected on this computer.")
    expect(sends).toHaveLength(0)
  })

  it('still fails once the send may have reached the chat', async () => {
    state.send = new Error('host socket closed')
    await expect(connected('work@example.com')).rejects.toThrow('host socket closed')
    expect(sends).toHaveLength(1)
  })
})
