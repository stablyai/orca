import { randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import type { AgentSessionConversationView } from '../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import type { BotChatHost } from './bot-chat-contract'
import { promoteBotChat } from './bot-chat-promote'

const HOME = randomUUID()
const LIVE = randomUUID()
const CALLER = randomUUID()

function conversation(sessionId: string, clearedInto?: string): AgentSessionConversationView {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: promotion reads provider and the root resolver reads conversationCommand; both are set.
  return {
    sessionId,
    provider: 'codex',
    ...(clearedInto
      ? {
          conversationCommand: {
            command: 'clear',
            phase: 'committed',
            replacementSessionId: clearedInto
          }
        }
      : {})
  } as unknown as AgentSessionConversationView
}

function rig(input: {
  home: string | null
  caller: string | null
  target: string
  live: string | null
}) {
  const revision = {}
  const records = [conversation(HOME, LIVE), conversation(LIVE), conversation(CALLER)]
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: promotion reads only these three store reads from the host.
  const host = {
    deps: {
      store: {
        getConversation: (id: string) => records.find((record) => record.sessionId === id) ?? null,
        listConversations: () => records,
        lineageRevision: () => revision
      }
    }
  } as unknown as BotChatHost
  const calls = { close: 0, save: 0, drop: 0, show: 0 }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: promotion reads only a bot's id, agent and chatSessionId.
  const bot = { id: 'bot-1', agent: 'codex', chatSessionId: input.home } as Bot
  return {
    calls,
    run: () =>
      promoteBotChat({
        host,
        bot,
        sessionId: input.target,
        callerSessionId: input.caller,
        resolveTarget: () => (input.live ? { sessionId: input.live } : null),
        show: async (_bot, sessionId) => {
          calls.show += 1
          return sessionId
        },
        deps: {
          bots: {
            list: () => [bot],
            setChatSession: async () => {
              calls.save += 1
              return bot
            }
          },
          closeChat: async () => {
            calls.close += 1
            return { stopped: true }
          },
          dropUnreadMail: async () => {
            calls.drop += 1
          }
        }
      })
  }
}

describe('promoting a chat to the Home Chat', () => {
  it('treats the live successor of the Home Chat as the Home Chat', async () => {
    const { run } = rig({ home: HOME, caller: LIVE, target: CALLER, live: null })
    await expect(run()).rejects.toThrow('No chat of this bot takes mail with that id.')
  })

  it('refuses a caller that is not the Home Chat', async () => {
    const { run, calls } = rig({ home: HOME, caller: CALLER, target: CALLER, live: CALLER })
    await expect(run()).rejects.toThrow('Only the bot’s own Home Chat')
    expect(calls).toEqual({ close: 0, save: 0, drop: 0, show: 0 })
  })

  it('shows the live session when the target is the Home Chat already, without retiring it', async () => {
    const { run, calls } = rig({ home: HOME, caller: null, target: HOME, live: LIVE })
    await expect(run()).resolves.toBe(LIVE)
    expect(calls).toEqual({ close: 0, save: 0, drop: 0, show: 1 })
  })
})
