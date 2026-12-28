import { afterEach, expect, it, vi } from 'vitest'
import { chatPaneKey } from '../../../shared/agent-session/view/chat-pane-address'
import { installPluginConversationActivityEvents } from './plugin-conversation-activity-events'
import type { PluginEventName } from '../../../shared/plugins/contributions/plugin-event-contribution'

const registry = vi.hoisted(() => ({
  getStructuredAgentSessionHost: vi.fn(),
  onStructuredAgentSessionHostChanged: () => () => {}
}))
vi.mock(
  '../../native-chat/agent-session-wire/host/structured-agent-session-registry',
  () => registry
)
afterEach(() => vi.useRealTimers())
it('never discloses a teammate chat id; revocation before delivery and a remote twin both fail closed', () => {
  vi.useFakeTimers()
  const owners = new Set(['session_a', 'session_revoked', 'session_remote'])
  let journal: (id: string) => void = () => {}
  let unread: (keys: ReadonlySet<string> | null) => void = () => {}
  registry.getStructuredAgentSessionHost.mockReturnValue({
    deps: {
      store: {
        getRecord: (id: string) => ({
          location: {
            workspaceId: 'home',
            executionHostId: id === 'session_remote' ? 'ssh:elsewhere' : 'local',
            wslDistro: null
          }
        }),
        deletedChats: { hasSession: () => false }
      }
    },
    observeJournalPublications: {
      onAnySession: (f: typeof journal) => {
        journal = f
        return () => {}
      }
    }
  })
  const delivered: unknown[] = []
  const events = {
    wantsEvent: () => true,
    emitEvent: (_name: PluginEventName, p: unknown) => {
      delivered.push(p)
    }
  }
  installPluginConversationActivityEvents(events, {
    chatTabPersonOf: (id) => (owners.has(id) ? 'owner' : 'no-one'),
    agentList: {
      subscribe: (f) => {
        unread = f
        return () => {}
      }
    }
  })
  vi.runOnlyPendingTimers()
  delivered.length = 0
  journal('session_private')
  unread(new Set([chatPaneKey('session_private')]))
  vi.runOnlyPendingTimers()
  expect(delivered).toEqual([])
  journal('session_a')
  journal('session_revoked')
  owners.delete('session_revoked')
  unread(new Set([chatPaneKey('session_a'), chatPaneKey('session_remote')]))
  vi.runOnlyPendingTimers()
  expect(delivered).toEqual([{ sessionIds: ['session_a'] }])
})
