import { afterEach, expect, it, vi } from 'vitest'
import { chatPaneKey } from '#shared/agent-session/view/chat-pane-address'
import { workspaceChangedPayloadSchema } from '#shared/plugins/events/plugin-events'
import type { PluginRuntimeDelegate } from '../workers/host-api/plugin-host-service-bindings'
import type { PluginActiveTab } from '../workers/host-api/plugin-workspace-projection'
import type { PluginEventAudience } from '../events/plugin-event-delivery'
import { watchPluginWorkspaceContext } from './plugin-runtime-binding'

afterEach(() => {
  vi.useRealTimers()
})

it('emits workspace.changed once per tab switch, and a session-only change only to agent readers', async () => {
  vi.useFakeTimers()
  let front: PluginActiveTab | null = { type: 'terminal', paneKey: 'tab-1:leaf-1' }
  const delegate: PluginRuntimeDelegate = {
    resolveActiveWorktreeContext: async () => ({
      worktreeId: 'wt',
      path: '/repo',
      branch: 'main',
      displayName: 'repo'
    }),
    listTerminals: async () => ({
      terminals: [{ handle: 'term-1', title: null, tabId: 'tab-1', leafId: 'leaf-1' }]
    }),
    readActiveTab: () => front,
    listAgentStatuses: () =>
      ['chat-a', 'chat-b'].map((chat) => ({
        paneKey: chatPaneKey(chat),
        worktreeId: 'wt',
        state: 'done' as const,
        stateStartedAt: 1,
        providerSession: { id: `session-of-${chat}` }
      })),
    sendTerminal: async () => ({ accepted: false }),
    dispatchPluginNotification: async () => ({ delivered: false })
  }
  const emitted: { terminal?: string; session?: string; audience?: PluginEventAudience }[] = []
  let tabSelectionChanged: (worktreeId: string) => void = () => {}
  const stop = watchPluginWorkspaceContext({
    delegate,
    events: {
      wantsEvent: () => true,
      emitEvent: (_event, payload, audience) => {
        const { context } = workspaceChangedPayloadSchema.parse(payload)
        emitted.push({
          terminal: context?.activeTerminalId,
          session: context?.activeSessionId,
          audience
        })
      }
    },
    onSessionWritten: () => () => {},
    onStateWritten: () => () => {},
    onTabSelectionChanged: (listener) => {
      tabSelectionChanged = listener
      return () => {}
    }
  })
  const switchTo = async (tab: PluginActiveTab | null): Promise<void> => {
    front = tab
    tabSelectionChanged('wt')
    await vi.advanceTimersByTimeAsync(200)
  }

  await switchTo(front)
  await switchTo(front)
  await switchTo({ type: 'agent-session', sessionId: 'chat-a' })
  await switchTo({ type: 'agent-session', sessionId: 'chat-b' })
  stop()

  expect(emitted).toEqual([
    { terminal: 'term-1', session: undefined, audience: undefined },
    // Nothing a plugin sees changed on the repeat, so nothing was sent.
    { terminal: undefined, session: 'session-of-chat-a', audience: undefined },
    // Chat to chat changes only the session, which plugins without agent:read never see.
    {
      terminal: undefined,
      session: 'session-of-chat-b',
      audience: { alsoRequires: 'agent:read' }
    }
  ])
})
