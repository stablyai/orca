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
      localSessionProviders: { 'chat-1': 'codex', 'chat-2': 'codex' },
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
  const check = (sessions: (typeof row)[], grant: 'history:read' | 'history:check-deletions') =>
    executePluginHostCall({
      pluginId: 'test.bookmarks',
      surface: 'worker',
      grantedCapabilities: [grant],
      method: 'agent.checkSessionDeletions',
      params: { sessions },
      services
    })

  expect(await check([row], 'history:read')).toMatchObject({ ok: false, code: 'capability_denied' })
  expect(
    await check(
      [row, { ...row, agent: 'claude' }, { ...row, sessionId: 'chat-1' }],
      'history:check-deletions'
    )
  ).toEqual({
    ok: true,
    value: { deleted: [row] }
  })
  const journal = { ...row, sessionId: 'chat-2', chatId: 'chat-2', workspaceId: null }
  const stillLive = { ...row, chatId: 'other-chat' }
  expect(
    await check([journal, { ...journal, agent: 'claude' }, stillLive], 'history:check-deletions')
  ).toEqual({ ok: true, value: { deleted: [journal] } })
  expect(
    await check([{ ...row, hostId: 'runtime:other' }], 'history:check-deletions')
  ).toMatchObject({
    ok: false,
    code: 'invalid_params'
  })
})
