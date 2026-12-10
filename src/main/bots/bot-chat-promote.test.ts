import { randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import type { AgentSessionConversationView } from '../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import type { BotChatHost } from './bot-chat-session'
import { promoteBotChat } from './bot-chat-promote'

const HOME = randomUUID()
const LIVE = randomUUID()
const CALLER = randomUUID()
const CLEARED_TARGET = randomUUID()
const CLEARED_LIVE = randomUUID()
const MOVED = randomUUID()

function conversation(sessionId: string, clearedInto?: string): AgentSessionConversationView {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: promotion reads provider and the root resolver reads conversationCommand; both are set.
  return {
    sessionId,
    provider: 'codex',
    location: { workspaceId: 'folder:home' },
    conversationName: 'Side chat',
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
  homeLive?: string
  caller: string | null
  target: string
  live: string | null
  /** What the target resolves to after the old Home's close, when it changed. */
  afterClose?: { sessionId: string } | null
}) {
  const revision = {}
  const records = [
    conversation(HOME, LIVE),
    conversation(LIVE),
    conversation(CALLER),
    conversation(CLEARED_TARGET, CLEARED_LIVE),
    conversation(CLEARED_LIVE),
    conversation(MOVED)
  ]
  const emptyQueue = { list: async () => [], get: async () => null }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: promotion reads only the store reads, the empty queue and the tab methods below.
  const host = {
    deps: {
      store: {
        getConversation: (id: string) => records.find((record) => record.sessionId === id) ?? null,
        listConversations: () => records,
        lineageRevision: () => revision
      }
    },
    conversation: async () => ({ journal: { queuedMessages: emptyQueue } }),
    serialize: async (_sessionId: string, work: () => Promise<void>) => await work(),
    setUserConversationName: async () => {},
    isSessionTabVisible: () => false,
    setSessionTabVisibility: async () => {}
  } as unknown as BotChatHost
  const calls = { close: 0, save: 0, drop: 0, show: 0 }
  const closeIds: string[] = []
  const freshHomes: (string | null)[] = []
  let targetResolves = 0
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: promotion reads only a bot's id, agent and chatSessionId.
  const bot = {
    id: 'bot-1',
    agent: 'codex',
    chatSessionId: input.home,
    folderWorkspaceId: 'home'
  } as Bot
  return {
    calls,
    closeIds,
    freshHomes,
    run: () =>
      promoteBotChat({
        host,
        bot,
        sessionId: input.target,
        callerSessionId: input.caller,
        resolveLive: (_host, sessionId) =>
          sessionId === input.home ? (input.homeLive ?? sessionId) : sessionId,
        resolveTarget: (_bot, sessionId) => {
          if (sessionId === input.target) {
            targetResolves += 1
            if (targetResolves > 1 && input.afterClose !== undefined) {
              return input.afterClose
            }
            return input.live ? { sessionId: input.live } : null
          }
          if (sessionId === input.home) {
            return { sessionId: input.homeLive ?? sessionId }
          }
          return null
        },
        startFreshHome: async (_host, freshBot) => {
          freshHomes.push(freshBot.chatSessionId ?? null)
          return 'fresh-home'
        },
        show: async (_bot, sessionId) => {
          calls.show += 1
          return sessionId
        },
        deps: {
          bots: {
            list: () => [bot],
            setHome: async (_id: string, _of: 'owner', _sessionId: string) => {
              calls.save += 1
              return bot
            }
          },
          closeChat: async (sessionId) => {
            calls.close += 1
            closeIds.push(sessionId)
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
  it('accepts the live successor as the caller from the Home Chat', async () => {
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

  it('promotes the successor of a /clear-ed target after the old Home closes', async () => {
    const { run } = rig({
      home: HOME,
      homeLive: LIVE,
      caller: null,
      target: CLEARED_TARGET,
      live: CLEARED_LIVE
    })
    await expect(run()).resolves.toBe(CLEARED_LIVE)
  })

  it('starts a fresh Home when the target stops while the old Home closes', async () => {
    const { run, calls, freshHomes } = rig({
      home: HOME,
      homeLive: LIVE,
      caller: null,
      target: CLEARED_TARGET,
      live: CLEARED_LIVE,
      afterClose: null
    })
    await expect(run()).rejects.toThrow('a new Home Chat was started')
    expect(calls.save).toBe(0)
    expect(freshHomes).toEqual([HOME])
  })

  it('promotes the successor when the target is /clear-ed during the close', async () => {
    const { run, calls } = rig({
      home: HOME,
      homeLive: LIVE,
      caller: null,
      target: CLEARED_TARGET,
      live: CLEARED_LIVE,
      afterClose: { sessionId: MOVED }
    })
    await expect(run()).resolves.toBe(MOVED)
    expect(calls.save).toBe(1)
  })

  it('closes the live successor of the old Home Chat', async () => {
    const { run, closeIds } = rig({
      home: HOME,
      homeLive: LIVE,
      caller: null,
      target: CLEARED_TARGET,
      live: CLEARED_LIVE
    })
    await expect(run()).resolves.toBe(CLEARED_LIVE)
    expect(closeIds).toEqual([LIVE])
  })
})
