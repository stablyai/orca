import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { RpcContext } from '../core'

const switchChatProvider = vi.fn()
const getRecord = vi.fn()

vi.mock('../../../native-chat/agent-session-wire/host/structured-agent-session-registry', () => ({
  getStructuredAgentSessionHost: () => ({ switchChatProvider, deps: { store: { getRecord } } })
}))
vi.mock('./bots-chat-reach', () => ({
  botChatTakingMail: async () => ({ sessionId: 'orca_session_id:chat-1' })
}))

import './bots-chats'
import { BOT_CHAT_AGENT_METHODS } from './bots-chat-agent'

const SET_AGENT = BOT_CHAT_AGENT_METHODS[0]!

async function setAgent(mode: string | undefined) {
  getRecord.mockReturnValue({ provider: 'claude', permissionMode: mode })
  switchChatProvider.mockResolvedValue({
    ok: true,
    record: { provider: 'antigravity', options: {} }
  })
  const runtime = {
    bots: {
      assertEnabled: () => undefined,
      list: () => [{ id: 'bot-1', name: 'Reviewer' }]
    },
    ensureStructuredAgentSessionHost: async () => undefined
  }
  await (SET_AGENT.handler as (p: unknown, c: unknown) => Promise<unknown>)(
    { bot: 'Reviewer', chatId: 'chat-1', agent: 'antigravity' },
    { runtime } as unknown as RpcContext
  )
}

describe('bots.chat.setAgent permission mode', () => {
  beforeEach(() => {
    switchChatProvider.mockReset()
    getRecord.mockReset()
  })

  it.each(['full-access', 'ask', 'auto'])(
    'keeps the chat mode %s across the switch',
    async (mode) => {
      await setAgent(mode)
      expect(switchChatProvider).toHaveBeenCalledWith('orca_session_id:chat-1', {
        provider: 'antigravity',
        permissionMode: mode
      })
    }
  )

  it('names no permission mode when the chat has none recorded', async () => {
    await setAgent(undefined)
    expect(switchChatProvider.mock.calls[0]![1]).not.toHaveProperty('permissionMode')
  })
})
