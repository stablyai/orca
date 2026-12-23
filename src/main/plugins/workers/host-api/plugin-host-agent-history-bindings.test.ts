import { expect, it } from 'vitest'
import { historyRowOfDeletedChat } from '../../../ai-vault/structured-sessions/history-row-ownership-lookup'
import { DeletedChats } from '../../../native-chat/chat-deletion/deleted-chats'
import { executePluginHostCall } from './plugin-host-methods'
import { bindPluginHostServices } from './plugin-host-service-bindings'

it('confirms only saved references belonging to a deleted chat on this host and agent', async () => {
  const deleted = new DeletedChats([
    {
      chatId: 'chat-1',
      sessionIds: ['chat-1', 'chat-2'],
      conversations: [
        { provider: 'codex', providerSessionId: 'thread-a' },
        { provider: 'codex', providerSessionId: 'thread-b' }
      ]
    }
  ])
  const services = bindPluginHostServices({
    pluginsDataDir: '',
    delegate: {
      historyDeletionCheck: async () => historyRowOfDeletedChat(deleted),
      resolveActiveWorktreeContext: async () => null,
      listTerminals: async () => ({ terminals: [] }),
      sendTerminal: async () => ({ accepted: false }),
      dispatchPluginNotification: async () => ({ delivered: false })
    }
  })
  const row = { hostId: 'local', agent: 'codex', sessionId: 'thread-b' }
  const check = (sessions: (typeof row)[]) =>
    executePluginHostCall({
      pluginId: 'test.bookmarks',
      surface: 'worker',
      grantedCapabilities: ['history:read'],
      method: 'agent.checkSessionDeletions',
      params: { sessions },
      services
    })

  expect(await check([row, { ...row, agent: 'claude' }, { ...row, sessionId: 'chat-1' }])).toEqual({
    ok: true,
    value: { deleted: [row] }
  })
  expect(await check([{ ...row, hostId: 'runtime:other' }])).toMatchObject({
    ok: false,
    code: 'invalid_params'
  })
})
