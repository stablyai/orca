import { expect, it, vi } from 'vitest'
import { executePluginHostCall } from './plugin-host-methods'
import type { PluginHostServices } from './plugin-host-method-bindings'

const getHost = vi.hoisted(() => vi.fn())
vi.mock('../../../native-chat/agent-session-wire/host/structured-agent-session-registry', () => ({
  getStructuredAgentSessionHost: getHost
}))
it('requires explicit activity consent and never reads remote, missing or deleted chat activity', async () => {
  const dbRead = vi.fn().mockResolvedValue({
    kind: 'conversation-activity',
    rows: [{ sessionId: 'session_local', lastMessageAt: 42, latestReplyRevision: 'revision' }]
  })
  getHost.mockReturnValue({
    deps: {
      store: {
        getRecord: (id: string) =>
          id === 'session_missing'
            ? null
            : {
                createdAt: 8,
                updatedAt: 999,
                location: {
                  executionHostId: id === 'session_remote' ? 'ssh:elsewhere' : 'local',
                  wslDistro: null,
                  workspaceId: 'same'
                }
              },
        deletedChats: { hasSession: (id: string) => id === 'session_deleted' }
      },
      journalDatabase: { readers: { database: dbRead } }
    }
  })
  const readConversationUnread = vi
    .fn()
    .mockImplementation((id: string) => (id === 'session_local' ? false : null))
  const names = [
    'session_local',
    'session_unknown',
    'session_remote',
    'session_deleted',
    'session_private',
    'session_missing'
  ]
  const call = {
    pluginId: 'example.activity',
    method: 'agent.listConversationActivity',
    params: { sessionIds: names },
    surface: 'worker' as const,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: This handler reads only this projection.
    services: {
      readConversationUnread,
      ownsConversation: (id: string) => id !== 'session_private'
    } as unknown as PluginHostServices
  }
  expect(
    await executePluginHostCall({ ...call, grantedCapabilities: ['agent:read', 'history:read'] })
  ).toMatchObject({ ok: false, code: 'capability_denied' })
  expect(getHost).not.toHaveBeenCalled()
  const unknown = { createdAt: null, lastMessageAt: null, latestReplyRevision: null, unread: null }
  expect(
    await executePluginHostCall({ ...call, grantedCapabilities: ['conversation:activity'] })
  ).toEqual({
    ok: true,
    value: {
      conversations: [
        {
          sessionId: names[0],
          createdAt: 8,
          lastMessageAt: 42,
          latestReplyRevision: 'revision',
          unread: false
        },
        { sessionId: names[1], ...unknown, createdAt: 8 },
        ...names.slice(2).map((sessionId) => ({ sessionId, ...unknown }))
      ]
    }
  })
  expect(dbRead).toHaveBeenCalledWith({
    kind: 'conversation-activity',
    sessionIds: names.slice(0, 2)
  })
})
