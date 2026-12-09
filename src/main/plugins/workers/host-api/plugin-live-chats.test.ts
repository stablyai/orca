import { expect, it } from 'vitest'
import { executePluginHostCall } from './plugin-host-methods'
import { bindPluginHostServices } from './plugin-host-service-bindings'
import { bindPluginLiveChatEvents } from '../../events/plugin-live-chat-events'
import type { PluginCapabilityKind } from '../../../../shared/plugins/capabilities/plugin-capabilities'
import { projectLiveChats } from './plugin-live-chats'
import type { RuntimeMobileSessionAgentTab } from '../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'

it('publishes only native tab metadata and never transfers a rename or status between siblings', () => {
  const chat = (sessionId: string, title: string): RuntimeMobileSessionAgentTab => ({
    type: 'agent-session',
    id: `tab-${sessionId}`,
    title,
    sessionId,
    agent: 'codex',
    isActive: false
  })
  const first = { ...chat('one', '甲🌱'), privateContent: 'not public' }
  const second = chat('two', '乙')
  const frame = { tabs: [first, second], publicationEpoch: 'live', snapshotVersion: 1 }
  const projected = projectLiveChats(frame)
  expect(projected).toEqual({
    sessions: [
      { sessionId: 'one', title: '甲🌱', agent: 'codex', state: null },
      { sessionId: 'two', title: '乙', agent: 'codex', state: null }
    ],
    truncated: false,
    unverifiable: false
  })
  const renamed = projectLiveChats({
    ...frame,
    tabs: [first, { ...second, title: '作業', chatStatus: { state: 'working', updatedAt: 5 } }]
  })
  expect(renamed.sessions[0]).toEqual(projected.sessions[0])
  expect(renamed.sessions[1]).toEqual({
    sessionId: 'two',
    title: '作業',
    agent: 'codex',
    state: 'working'
  })
  expect(projectLiveChats({ ...frame, tabs: [], publicationEpoch: 'none' }).unverifiable).toBe(true)
})

it('gates the real worker method and does not read a remote or ambiguously owned tab frame', async () => {
  let grantedCapabilities: PluginCapabilityKind[] = []
  let hostId = 'local'
  let twin = false
  let reads = 0
  const services = bindPluginHostServices({
    pluginsDataDir: '',
    delegate: {
      callRuntime: async (_method, params) => ({
        worktree: {
          id: 'workspace',
          identity: { key: 'unique' },
          hostId: twin && JSON.stringify(params).includes('id:workspace') ? 'ssh:other' : hostId
        }
      }),
      readChatTabFrame: async (worktree) => {
        reads++
        return {
          worktree,
          activeTabId: null,
          activeGroupId: null,
          activeTabType: null,
          publicationEpoch: 'published',
          snapshotVersion: 1,
          tabs: []
        }
      },
      resolveActiveWorktreeContext: async () => null,
      listTerminals: async () => ({ terminals: [] }),
      sendTerminal: async () => ({ accepted: false }),
      dispatchPluginNotification: async () => ({ delivered: false })
    }
  })
  const call = () =>
    executePluginHostCall({
      pluginId: 'test.deck',
      method: 'agent.listLiveChats',
      params: { workspaceId: 'identity:unique' },
      surface: 'worker',
      services,
      grantedCapabilities
    })
  expect(await call()).toMatchObject({ ok: false, code: 'capability_denied' })
  grantedCapabilities = ['agent:read']
  expect(await call()).toEqual({
    ok: true,
    value: {
      workspaceId: 'identity:unique',
      hostId: 'local',
      sessions: [],
      truncated: false,
      unverifiable: false
    }
  })
  hostId = 'runtime:other'
  expect(await call()).toMatchObject({ ok: false, code: 'unavailable' })
  hostId = 'local'
  twin = true
  expect(await call()).toMatchObject({ ok: false, code: 'unavailable' })
  expect(reads).toBe(1)
})

it('holds a chat status feed only while a plugin is interested', () => {
  let interested = false
  let feeds = 0
  let sync = () => {}
  const dispose = bindPluginLiveChatEvents(
    {
      onMobileSessionTabsChanged: () => {
        feeds++
        return () => {
          feeds--
        }
      }
    },
    {
      onChanged(fn) {
        sync = fn
        return () => {}
      },
      options: { isPluginSystemEnabled: () => true },
      panelBridge: { isDisposed: false, onInterestChanged: () => () => {} },
      wantsEvent: () => interested,
      emitEvent: () => {}
    }
  )
  expect(feeds).toBe(0)
  interested = true
  sync()
  sync()
  expect(feeds).toBe(1)
  interested = false
  sync()
  expect(feeds).toBe(0)
  dispose()
})
