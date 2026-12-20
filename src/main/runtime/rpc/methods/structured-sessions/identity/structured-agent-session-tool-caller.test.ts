import { beforeEach, describe, expect, it, vi } from 'vitest'

const acting = vi.hoisted(() => {
  const state: { refuse: boolean; gate: null | (() => Promise<void>) } = {
    refuse: false,
    gate: null
  }
  return state
})
const bots = vi.hoisted(() => {
  const state: { ofSession: { id: string } | null } = { ofSession: null }
  return state
})

vi.mock('../../../orchestration/callers/orchestration-session-caller', () => ({
  readActingSessionRecord: async (_runtime: unknown, claimed: string) => {
    if (acting.gate) {
      const wait = acting.gate
      acting.gate = null
      await wait()
    }
    if (acting.refuse) {
      throw new Error(`No Orca agent session ${claimed} exists on this host.`)
    }
    return { sessionId: claimed, record: {} }
  }
}))
vi.mock('../../../../../bots/bot-session-tabs', () => ({
  botOfSession: () => bots.ofSession
}))
vi.mock(
  '../../../../orchestration/terminal-authority/structured-sessions/structured-worker-authority',
  () => ({ resolveStructuredWorkerIdentityForSession: () => null })
)

import {
  chatCallCaller,
  STRUCTURED_AGENT_SESSION_TOOL_CALLER_METHODS
} from './structured-agent-session-tool-caller'
import { sharedToolProcessCaller } from '../../../../agent-session/environment/shared-tool-process-callers'

const runtime = {
  ensureStructuredAgentSessionHost: async () => {},
  bots: { enabled: () => true, list: () => [] }
}
const method =
  (name: string) =>
  (params: unknown, ctx: unknown): Promise<unknown> => {
    const found = STRUCTURED_AGENT_SESSION_TOOL_CALLER_METHODS.find((entry) => entry.name === name)
    if (!found) {
      throw new Error(name)
    }
    return Reflect.apply(found.handler, undefined, [params, ctx])
  }
const granted: string[] = []
const relay = (tokens: Record<string, string>, grantAnswer = 'fresh-tok') => ({
  tokenOf: (botId: string) => tokens[botId] ?? null,
  grantOwn: async (bot: { id: string }) => {
    granted.push(bot.id)
    return grantAnswer
  }
})

beforeEach(() => {
  acting.refuse = false
  acting.gate = null
  bots.ofSession = null
  granted.length = 0
})

describe('chatCallCaller', () => {
  it("carries a bot chat's session and the bot's token, so the call keeps the bot's limits", async () => {
    bots.ofSession = { id: 'bot-1' }
    const { caller } = await chatCallCaller(runtime, 'chat-1', relay({ 'bot-1': 'tok' }))
    expect(caller).toEqual({
      ORCA_AGENT_SESSION_ID: 'chat-1',
      ORCA_BOT_TOOLS_TOKEN: 'tok'
    })
    // A bot that already has a token keeps it: no running chat's reach changes.
    expect(granted).toEqual([])
  })

  it('gives a bot none of whose chats ran yet a token of its own', async () => {
    bots.ofSession = { id: 'bot-1' }
    const { caller } = await chatCallCaller(runtime, 'chat-1', relay({}))
    expect(granted).toEqual(['bot-1'])
    expect(caller).toEqual({
      ORCA_AGENT_SESSION_ID: 'chat-1',
      ORCA_BOT_TOOLS_TOKEN: 'fresh-tok'
    })
  })

  it('names no one for a bot that still has no token: the call would pass as the owner', async () => {
    bots.ofSession = { id: 'bot-1' }
    const { caller } = await chatCallCaller(runtime, 'chat-1', relay({}, ''))
    expect(caller).toBeNull()
  })

  it('carries only the session for a chat that is no bot', async () => {
    const { caller } = await chatCallCaller(runtime, 'chat-2', relay({}))
    expect(caller).toEqual({ ORCA_AGENT_SESSION_ID: 'chat-2' })
  })

  it('refuses a chat that does not run on this host', async () => {
    acting.refuse = true
    await expect(chatCallCaller(runtime, 'chat-x', relay({}))).rejects.toThrow()
  })
})

describe('agentSession.chatCallToken', () => {
  it('is issued only to this host’s own window, never to a CLI or a paired device', async () => {
    const issue = method('agentSession.chatCallToken')
    for (const caller of [
      { kind: 'local-cli' },
      { kind: 'paired-device', deviceId: 'phone' },
      undefined
    ]) {
      await expect(issue({ sessionId: 'chat-2' }, { runtime, caller })).rejects.toThrow('forbidden')
    }
    await expect(
      method('agentSession.endChatCallToken')(
        { sessionId: 'chat-2', token: 'x' },
        { runtime, caller: { kind: 'local-cli' } }
      )
    ).rejects.toThrow('forbidden')
  })

  it("gives the window a token its call's CLI trades for the chat, until the call ends", async () => {
    const desktop = { runtime, caller: { kind: 'desktop' } }
    const issued = await method('agentSession.chatCallToken')({ sessionId: 'chat-2' }, desktop)
    const token: unknown = Reflect.get(Object(issued), 'token')
    if (typeof token !== 'string') {
      throw new Error('no token issued')
    }
    const trade = method('agentSession.toolCaller')
    expect(await trade({ token }, { caller: { kind: 'local-cli' } })).toEqual({
      env: { ORCA_AGENT_SESSION_ID: 'chat-2' }
    })
    await method('agentSession.endChatCallToken')({ sessionId: 'chat-2', token }, desktop)
    expect(sharedToolProcessCaller(token)).toBeNull()
    expect(await trade({ token }, { caller: { kind: 'local-cli' } })).toEqual({
      env: null
    })
  })

  it('drops a superseded async issuance without disturbing the newer call token', async () => {
    const desktop = { runtime, caller: { kind: 'desktop' } }
    let releaseFirst: () => void = () => {}
    acting.gate = () =>
      new Promise<void>((resolve) => {
        releaseFirst = resolve
      })

    const firstPending = method('agentSession.chatCallToken')({ sessionId: 'chat-race' }, desktop)
    const secondIssued = await method('agentSession.chatCallToken')(
      { sessionId: 'chat-race' },
      desktop
    )
    const secondToken: unknown = Reflect.get(Object(secondIssued), 'token')
    if (typeof secondToken !== 'string') {
      throw new Error('no second token issued')
    }
    releaseFirst()
    const firstIssued = await firstPending
    expect(firstIssued).toEqual({ token: null })
    expect(sharedToolProcessCaller(secondToken)).toEqual({
      ORCA_AGENT_SESSION_ID: 'chat-race'
    })
    await method('agentSession.endChatCallToken')(
      { sessionId: 'chat-race', token: secondToken },
      desktop
    )
  })
})
