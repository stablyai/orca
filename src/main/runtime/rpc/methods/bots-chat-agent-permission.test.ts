import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { RpcContext } from '../core'

const switchChatProvider = vi.fn()
const getRecord = vi.fn()

vi.mock('../../../native-chat/agent-session-wire/host/structured-agent-session-registry', () => ({
  getStructuredAgentSessionHost: () => ({
    mutations: { switchChatProvider },
    deps: { store: { getRecord } }
  })
}))
vi.mock('./bots/chats/chat-reach', () => ({
  botChatTakingMail: async () => ({ sessionId: 'orca_session_id:chat-1' })
}))

import './bots-chats'
import { BOT_CHAT_AGENT_METHODS } from './bots-chat-agent'

const SET_AGENT = BOT_CHAT_AGENT_METHODS[0]!

async function setAgent(
  mode: string | undefined,
  agent = 'antigravity',
  client: Partial<RpcContext> = {}
) {
  getRecord.mockReturnValue({ provider: 'claude', permissionMode: mode })
  switchChatProvider.mockResolvedValue({
    ok: true,
    record: { provider: 'antigravity', options: {} }
  })
  const runtime = {
    parts: {
      bots: {
        records: {
          assertEnabled: () => undefined,
          list: () => [{ id: 'bot-1', name: 'Reviewer' }]
        }
      },
      chatHost: { ensureStructuredAgentSessionHost: async () => undefined }
    }
  }
  await (SET_AGENT.handler as (p: unknown, c: unknown) => Promise<unknown>)(
    { bot: 'Reviewer', chatId: 'chat-1', agent },
    { runtime, ...client } as unknown as RpcContext
  )
}

describe('bots.chat.setAgent permission mode', () => {
  beforeEach(() => {
    switchChatProvider.mockReset()
    getRecord.mockReset()
  })

  it('asks the switch to keep the chat permission mode', async () => {
    await setAgent('full-access')
    expect(switchChatProvider).toHaveBeenCalledWith('orca_session_id:chat-1', {
      provider: 'antigravity',
      keepPermissionMode: true
    })
  })

  it('refuses an agent the calling client cannot show', async () => {
    await expect(
      setAgent('full-access', 'pi', { clientKind: 'mobile', clientCapabilities: [] })
    ).rejects.toThrow()
    expect(switchChatProvider).not.toHaveBeenCalled()
  })
})
