// An end op names its chat by lineage root, read from the chat store; a first request on a runtime
// whose chat host is not built yet must name it the way its repeat will.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { RpcContext } from '../core'
import { makeTestBot } from '../../../bots/bot.test-fixture'

const SUCCESSOR = 'a1b2c3d4-0000-4000-8000-000000000002'
const ROOT = 'a1b2c3d4-0000-4000-8000-000000000001'
const chats = vi.hoisted((): { hostBuilt: boolean; keys: string[] } => ({
  hostBuilt: false,
  keys: []
}))

// The /clear successor resolves to its root only once the chat store is readable.
vi.mock('../../../bots/chat-end/bot-chat-end-target', () => ({
  canonicalBotChatId: (id: string) => (chats.hostBuilt && id === SUCCESSOR ? ROOT : id),
  lookUpBotChatEndTarget: vi.fn()
}))
vi.mock('../../../bots/chat-end/bot-chat-end-ops', () => ({
  runBotChatEndOp: async (op: { key: string }) => {
    chats.keys.push(op.key)
    return { outcome: 'ended', title: null }
  }
}))

const BOT = makeTestBot({ id: 'bot-1' })
vi.mock('./bots-caller-bot', () => ({
  namedOrCallerBot: () => ({ bot: BOT, caller: undefined, callerBot: null })
}))

const { BOT_END_CHAT_METHOD } = await import('./bots-end-chat')

function context(): RpcContext {
  const runtime = {
    bots: { assertEnabled: () => {} },
    ensureStructuredAgentSessionHost: async () => {
      chats.hostBuilt = true
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only these runtime members before the mocked op runs.
  return { runtime: runtime as never, caller: { kind: 'desktop' } }
}

beforeEach(() => {
  chats.hostBuilt = false
  chats.keys = []
})

describe('an end op naming a /clear successor', () => {
  it('has the same key on a cold runtime as on its repeat', async () => {
    const params = BOT_END_CHAT_METHOD.params.parse({
      opId: 'op-cold-1',
      botId: BOT.id,
      chat: SUCCESSOR,
      intent: 'end'
    })

    await BOT_END_CHAT_METHOD.handler(params, context())
    await BOT_END_CHAT_METHOD.handler(params, context())

    expect(chats.keys).toHaveLength(2)
    expect(chats.keys[0]).toBe(chats.keys[1])
    expect(chats.keys[0]).toContain(ROOT)
  })
})
