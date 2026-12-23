import { expect, it } from 'vitest'
import { aiVaultSessionAt } from '../../../../shared/ai-vault/session-display/ai-vault-session-test-fixture'
import { buildOrcaJournalSessionPath } from '../../../../shared/ai-vault/session-display/orca-journal-session-path'
import { deletedLocalChatOwner } from '../../../ai-vault/structured-sessions/history-row-ownership-lookup'
import { DeletedChats } from '../../../native-chat/chat-deletion/deleted-chats'
import { pluginAgentHistory, pluginHistoryListIdentity } from './plugin-agent-history'
import { executePluginHostCall } from './plugin-host-methods'
import { bindPluginHostServices } from './plugin-host-service-bindings'

it('keeps Pi transcript paths out of plugin IDs and generated titles', async () => {
  const row = {
    ...aiVaultSessionAt('/project'),
    agent: 'pi',
    filePath: buildOrcaJournalSessionPath('/data/history.db', 'chat'),
    sessionId: '/private/sessions/example.jsonl',
    title: 'Pi /private'
  }
  const read = async () => ({
    sessions: [
      row,
      { ...row, filePath: '/sessions/pi.jsonl' },
      { ...row, sessionId: '../relative.jsonl' }
    ]
  })
  const { sessions } = await pluginAgentHistory(read, read, null)
  expect(sessions.map(pluginHistoryListIdentity)).toEqual([
    {
      sessionId: '4233556310c5bb1ec7832659366717575efe4b0e6c0db2ab4ae2959402c5ce00',
      title: 'Pi 42335563'
    },
    null,
    null
  ])
  expect(sessions[0]?.sessionId).toBe('/private/sessions/example.jsonl')
})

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
      historyDeletionCheck: async () => deletedLocalChatOwner(deleted),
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

  const owned = { ...row, chatId: 'chat-1' }
  const otherAccount = { ...row, workspaceId: 'folder:other' }
  const journal = { ...row, sessionId: 'chat-2', chatId: 'chat-2', workspaceId: null }
  const stillLive = { ...row, chatId: 'other-chat' }
  expect(await check([owned], 'history:read')).toMatchObject({
    ok: false,
    code: 'capability_denied'
  })
  expect(
    await check(
      [row, otherAccount, owned, { ...journal, agent: 'claude' }, stillLive, journal],
      'history:check-deletions'
    )
  ).toEqual({ ok: true, value: { deleted: [owned, journal] } })
  expect(
    await check([{ ...row, hostId: 'runtime:other' }], 'history:check-deletions')
  ).toMatchObject({
    ok: false,
    code: 'invalid_params'
  })
})

it('does not extend an existing history approval to native chat ids', async () => {
  const result = await executePluginHostCall({
    pluginId: 'test.bookmarks',
    surface: 'worker',
    grantedCapabilities: ['history:read'],
    method: 'agent.listSessions',
    params: { includeChatIds: true },
    services: null
  })
  expect(result).toMatchObject({ ok: false, code: 'capability_denied' })
})
