import { expect, it } from 'vitest'
import { aiVaultSessionAt } from '../../../../shared/ai-vault/session-display/ai-vault-session-test-fixture'
import { buildOrcaJournalSessionPath } from '../../../../shared/ai-vault/session-display/orca-journal-session-path'
import { DeletedChats } from '../../../native-chat/chat-deletion/deleted-chats'
import { pluginAgentHistory, pluginHistoryListIdentity } from './plugin-agent-history'
import { executePluginHostCall } from './plugin-host-methods'
import { bindPluginHostServices } from './plugin-host-service-bindings'

it('keeps Pi bookmarks addressable without exposing paths in IDs or generated titles', async () => {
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
      { ...row, filePath: '/sessions/pi.jsonl', sessionId: 'pi%42', title: 'Example' },
      { ...row, filePath: '/sessions/pi.jsonl', sessionId: 'pi/a', title: 'Header' },
      {
        ...row,
        filePath: '/sessions/literal.jsonl',
        sessionId: '1bb5a19d64a0f0d48a2290d738a0f2e17763b22f6d45ac0c5607744491a4effd-pi',
        title: 'Literal'
      }
    ]
  })
  const { sessions } = await pluginAgentHistory(read, read, null)
  expect(sessions.map(pluginHistoryListIdentity)).toEqual([
    {
      sessionId: '4233556310c5bb1ec7832659366717575efe4b0e6c0db2ab4ae2959402c5ce00-pi',
      title: 'Pi 42335563'
    },
    { sessionId: 'pi%42', title: 'Example' },
    {
      sessionId: '1bb5a19d64a0f0d48a2290d738a0f2e17763b22f6d45ac0c5607744491a4effd-pi',
      title: 'Header'
    },
    {
      sessionId: 'c5c68ce17d84fba1880db86f68cc8312afc7d102288d78b26b9f995c42adb566-pi',
      title: 'Literal'
    }
  ])
  expect(sessions[0]?.sessionId).toBe('/private/sessions/example.jsonl')
})

it('confirms only supplied native chat IDs with local deletion evidence', async () => {
  const deleted = new DeletedChats([
    {
      chatId: 'chat-1',
      sessionIds: ['chat-1', 'chat-2', 'remote'],
      localSessionIds: ['chat-1', 'chat-2'],
      conversations: [{ provider: 'codex', providerSessionId: 'thread-b' }]
    },
    { chatId: 'legacy', sessionIds: ['legacy'], conversations: [] }
  ])
  const services = bindPluginHostServices({
    pluginsDataDir: '',
    delegate: {
      historyDeletionCheck: async () => deleted.hasLocalSession,
      resolveActiveWorktreeContext: async () => null,
      listTerminals: async () => ({ terminals: [] }),
      sendTerminal: async () => ({ accepted: false }),
      dispatchPluginNotification: async () => ({ delivered: false })
    }
  })
  const row = { hostId: 'local', chatId: 'chat-2' }
  const check = (sessions: unknown[], grant: 'history:read' | 'history:check-deletions') =>
    executePluginHostCall({
      pluginId: 'test.bookmarks',
      surface: 'worker',
      grantedCapabilities: [grant],
      method: 'agent.checkSessionDeletions',
      params: { sessions },
      services
    })

  const sibling = { ...row, chatId: 'chat-1' }
  expect(await check([row], 'history:read')).toMatchObject({
    ok: false,
    code: 'capability_denied'
  })
  expect(
    await check(
      [
        row,
        { ...row, chatId: 'remote' },
        { ...row, chatId: 'legacy' },
        { ...row, chatId: 'thread-b' },
        sibling
      ],
      'history:check-deletions'
    )
  ).toEqual({ ok: true, value: { deleted: [row, sibling] } })
  for (const invalid of [
    { ...row, hostId: 'runtime:other' },
    { hostId: 'local', agent: 'codex', sessionId: 'chat-2' }
  ]) {
    expect(await check([invalid], 'history:check-deletions')).toMatchObject({
      ok: false,
      code: 'invalid_params'
    })
  }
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
