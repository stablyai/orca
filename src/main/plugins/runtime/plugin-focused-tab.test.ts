import { describe, expect, it, vi } from 'vitest'
import type { AgentSessionProviderHandleLink } from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { workspaceChangedPayloadSchema } from '../../../shared/plugins/events/plugin-events'
import type { RuntimeMobileSessionTabsSnapshot } from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { MobileSessionSnapshotsByWorktree } from '../../runtime/session-tabs/publication/mobile-session-snapshots-by-worktree'
import {
  pluginWorkspaceTerminal,
  projectPluginActiveAgent
} from '../workers/host-api/plugin-workspace-projection'
import type { PluginRuntimeDelegate } from '../workers/host-api/plugin-host-service-bindings'
import { pluginFocusedTab } from './plugin-focused-tab'
import { watchPluginWorkspaceContext } from './plugin-runtime-binding'

const LEAF = '11111111-1111-4111-8111-111111111111'

function snapshot(activeTabId: string, snapshotVersion = 1): RuntimeMobileSessionTabsSnapshot {
  const row = { title: 'tab', isActive: false }
  return {
    worktree: 'folder:bot',
    publicationEpoch: 'epoch-1',
    snapshotVersion,
    activeGroupId: 'group-1',
    activeTabId,
    activeTabType: null,
    tabs: [
      { ...row, type: 'agent-session', id: 'tab-a', sessionId: 'chat-aaaaaaaa', agent: 'claude' },
      { ...row, type: 'agent-session', id: 'tab-b', sessionId: 'chat-bbbbbbbb', agent: 'codex' },
      { ...row, type: 'terminal', id: 'term-tab', parentTabId: 'tab-t', leafId: LEAF },
      {
        ...row,
        type: 'file',
        id: 'file-tab',
        filePath: '/bot/a.ts',
        relativePath: 'a.ts',
        language: 'typescript',
        isDirty: false
      }
    ]
  }
}

function link(linkId: string, nativeId: string): AgentSessionProviderHandleLink {
  return {
    linkId,
    handle: { transport: 'claude-sdk', agent: 'claude', nativeId },
    origin: 'created',
    mintedAtFence: 1,
    observedAt: 1
  }
}

const records = new Map([
  [
    'chat-aaaaaaaa',
    { providerHandleChain: [link('l1', 'old-claude-session'), link('l2', 'claude-session-a')] }
  ]
])
const readRecord = (id: string) => records.get(id) ?? null

describe('focused session in workspace context', () => {
  const terminals = [
    pluginWorkspaceTerminal({ handle: 'term_1', title: 'shell', tabId: 'tab-t', leafId: LEAF })
  ]
  const rows = [
    {
      paneKey: `tab-t:${LEAF}`,
      state: 'working' as const,
      agentType: 'claude',
      stateStartedAt: 1,
      providerSession: { id: 'claude-session-t' }
    }
  ]
  const project = (activeTabId: string, published = true) =>
    projectPluginActiveAgent(
      pluginFocusedTab(published ? snapshot(activeTabId) : undefined, readRecord),
      terminals,
      rows
    )

  it('names the focused chat, terminal, or neither', () => {
    expect(project('tab-a')).toEqual({
      surface: 'chat',
      orcaSessionId: 'chat-aaaaaaaa',
      providerSessionId: 'claude-session-a',
      terminalId: null,
      agent: 'claude'
    })
    expect(project('tab-b')).toEqual({
      surface: 'chat',
      orcaSessionId: 'chat-bbbbbbbb',
      providerSessionId: null,
      terminalId: null,
      agent: 'codex'
    })
    expect(project('term-tab')).toEqual({
      surface: 'terminal',
      orcaSessionId: null,
      providerSessionId: 'claude-session-t',
      terminalId: 'term_1',
      agent: 'claude'
    })
    expect(project('file-tab')).toBeNull()
    expect(project('tab-a', false)).toBeUndefined()
  })

  it('emits workspace.changed when another chat is focused in the same workspace', async () => {
    const snapshots = new MobileSessionSnapshotsByWorktree()
    snapshots.set('folder:bot', snapshot('tab-a'))
    const emitted: unknown[] = []
    const delegate: PluginRuntimeDelegate = {
      resolveActiveWorktreeContext: async () => ({
        worktreeId: 'folder:bot',
        path: '/bot',
        branch: '',
        displayName: 'CRM bot'
      }),
      listTerminals: async () => ({ terminals: [] }),
      sendTerminal: async () => ({ accepted: false }),
      dispatchPluginNotification: async () => ({ delivered: false }),
      readFocusedTab: (worktreeId) => pluginFocusedTab(snapshots.get(worktreeId), readRecord)
    }
    const stop = watchPluginWorkspaceContext({
      delegate,
      events: { emitEvent: (_event, payload) => emitted.push(payload), wantsEvent: () => true },
      onSessionWritten: () => () => {},
      onStateWritten: () => () => {},
      onFocusedTabChanged: (listener) => snapshots.onActiveTabChanged(listener),
      delayMs: 0
    })
    const activeSessions = () =>
      emitted.map(
        (payload) =>
          workspaceChangedPayloadSchema.parse(payload).context?.activeAgent?.orcaSessionId
      )

    snapshots.set('folder:bot', snapshot('tab-b', 2))
    await vi.waitFor(() => expect(activeSessions()).toEqual(['chat-bbbbbbbb']))
    // A republish that keeps the focused tab is not a focus change.
    snapshots.set('folder:bot', snapshot('tab-b', 3))
    snapshots.set('folder:bot', snapshot('tab-a', 4))
    await vi.waitFor(() => expect(activeSessions()).toEqual(['chat-bbbbbbbb', 'chat-aaaaaaaa']))
    stop()
  })
})
