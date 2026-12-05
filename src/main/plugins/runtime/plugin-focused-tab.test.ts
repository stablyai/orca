import { describe, expect, it, vi } from 'vitest'
import type { AgentSessionProviderHandleLink } from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { workspaceChangedPayloadSchema } from '../../../shared/plugins/events/plugin-events'
import type { RuntimeMobileSessionTabsSnapshot } from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { MobileSessionSnapshotsByWorktree } from '../../runtime/session-tabs/publication/mobile-session-snapshots-by-worktree'
import {
  pluginGrantedEventPayload,
  pluginWorkspaceTerminal,
  projectPluginActiveAgent
} from '../workers/host-api/plugin-workspace-projection'
import type { PluginRuntimeDelegate } from '../workers/host-api/plugin-host-service-bindings'
import type { PluginWorkspaceContext } from '../workers/host-api/plugin-workspace-projection'
import { pluginFocusedTab } from './plugin-focused-tab'
import { watchPluginWorkspaceContext, type PluginAgentStatusChange } from './plugin-runtime-binding'
import type { PluginCapabilityKind } from '../../../shared/plugins/capabilities/plugin-capabilities'

const LEAF = '11111111-1111-4111-8111-111111111111'

function snapshot(
  activeTabId: string | null,
  snapshotVersion = 1
): RuntimeMobileSessionTabsSnapshot {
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

  it('shows the agent identity only to plugins with agent:read', () => {
    const payload = {
      context: {
        branch: '',
        displayName: 'CRM bot',
        terminals: [],
        activeAgent: project('tab-a')
      }
    }
    const activeAgent = (granted: PluginCapabilityKind[]) =>
      workspaceChangedPayloadSchema.parse(
        pluginGrantedEventPayload('workspace.changed', payload, granted)
      ).context?.activeAgent
    expect(activeAgent(['workspace:read'])).toEqual({
      surface: 'chat',
      orcaSessionId: 'chat-aaaaaaaa',
      providerSessionId: null,
      terminalId: null,
      agent: null
    })
    expect(activeAgent(['workspace:read', 'agent:read'])).toEqual(project('tab-a'))
  })

  it('emits workspace.changed when another chat is focused, and when its provider session appears', async () => {
    const watcher = startWatcher()
    const { snapshots, emitted, records } = watcher
    snapshots.set('folder:bot', snapshot('tab-a'))
    const activeSessions = () => emitted.map((context) => context?.activeAgent?.orcaSessionId)

    snapshots.set('folder:bot', snapshot('tab-b', 2))
    await vi.waitFor(() => expect(activeSessions()).toEqual(['chat-bbbbbbbb']))
    // A republish that keeps the focused tab is not a focus change.
    snapshots.set('folder:bot', snapshot('tab-b', 3))
    snapshots.set('folder:bot', snapshot('tab-a', 4))
    await vi.waitFor(() => expect(activeSessions()).toEqual(['chat-bbbbbbbb', 'chat-aaaaaaaa']))
    snapshots.set('folder:bot', snapshot('tab-b', 5))
    await vi.waitFor(() => expect(emitted).toHaveLength(3))
    records.set('chat-bbbbbbbb', { providerHandleChain: [link('l3', 'codex-thread-b')] })
    watcher.statusChanged({ sessionIds: new Set(['chat-bbbbbbbb']) })
    await vi.waitFor(() =>
      expect(emitted[3]?.activeAgent?.providerSessionId).toBe('codex-thread-b')
    )
    watcher.stop()
  })

  it('emits the new provider session when a focused chat replaces its handle', async () => {
    const watcher = startWatcher()
    watcher.snapshots.set('folder:bot', snapshot('tab-b'))
    watcher.snapshots.set('folder:bot', snapshot('tab-a', 2))
    await vi.waitFor(() =>
      expect(watcher.emitted[0]?.activeAgent?.providerSessionId).toBe('claude-session-a')
    )
    watcher.records.set('chat-aaaaaaaa', {
      providerHandleChain: [link('l2', 'claude-session-a'), link('l4', 'claude-session-a2')]
    })
    watcher.statusChanged({ sessionIds: new Set(['chat-aaaaaaaa']) })
    await vi.waitFor(() =>
      expect(watcher.emitted[1]?.activeAgent?.providerSessionId).toBe('claude-session-a2')
    )
    watcher.stop()
  })

  it('emits on the first status change of the focused terminal after a plugin subscribes', async () => {
    const watcher = startWatcher()
    watcher.setListening(false)
    watcher.snapshots.set('folder:bot', snapshot('term-tab'))
    // The check this publish schedules finds no listener, so the watcher has nothing focused.
    await vi.waitFor(() => expect(watcher.listenerQueries()).toBe(1))
    watcher.setListening(true)
    watcher.statusChanged({ paneKeys: new Set([`tab-t:${LEAF}`]) })
    await vi.waitFor(() => expect(watcher.emitted[0]?.activeAgent?.surface).toBe('terminal'))
    watcher.stop()
  })

  it('emits when a workspace is first published with no tab in front', async () => {
    const watcher = startWatcher()
    watcher.sessionWritten()
    await vi.waitFor(() => expect(watcher.emitted).toHaveLength(1))
    expect(watcher.emitted[0]).not.toHaveProperty('activeAgent')
    watcher.snapshots.set('folder:bot', snapshot(null))
    await vi.waitFor(() => expect(watcher.emitted[1]?.activeAgent).toBeNull())
    watcher.stop()
  })

  it('keeps a newer workspace when an older, slower read finishes last', async () => {
    let finishOldRead: (displayName: string) => void = () => {}
    const reads = [
      new Promise<string>((resolve) => {
        finishOldRead = resolve
      }),
      Promise.resolve('new workspace')
    ]
    const watcher = startWatcher(() => reads.shift() ?? Promise.resolve('later'))
    watcher.sessionWritten()
    await vi.waitFor(() => expect(reads).toHaveLength(1))
    watcher.sessionWritten()
    await vi.waitFor(() => expect(watcher.emitted).toHaveLength(1))
    finishOldRead('old workspace')
    // Reading the focused tab is the old read's last step before it would emit.
    await vi.waitFor(() => expect(watcher.focusReads()).toBe(2))
    expect(watcher.emitted.map((context) => context?.displayName)).toEqual(['new workspace'])
    watcher.stop()
  })
})

function startWatcher(readDisplayName: () => Promise<string> = async () => 'CRM bot') {
  const snapshots = new MobileSessionSnapshotsByWorktree()
  const records = new Map([
    ['chat-aaaaaaaa', { providerHandleChain: [link('l2', 'claude-session-a')] }]
  ])
  const emitted: PluginWorkspaceContext[] = []
  let statusChanged: (change: PluginAgentStatusChange) => void = () => {}
  let sessionWritten: () => void = () => {}
  let listening = true
  let listenerQueries = 0
  let focusReads = 0
  const delegate: PluginRuntimeDelegate = {
    resolveActiveWorktreeContext: async () => ({
      worktreeId: 'folder:bot',
      path: '/bot',
      branch: '',
      displayName: await readDisplayName()
    }),
    listTerminals: async () => ({ terminals: [] }),
    sendTerminal: async () => ({ accepted: false }),
    dispatchPluginNotification: async () => ({ delivered: false }),
    readFocusedTab: (worktreeId) => {
      focusReads += 1
      return pluginFocusedTab(snapshots.get(worktreeId), (id) => records.get(id) ?? null)
    }
  }
  const stop = watchPluginWorkspaceContext({
    delegate,
    events: {
      emitEvent: (_event, payload) =>
        emitted.push(workspaceChangedPayloadSchema.parse(payload).context),
      wantsEvent: () => {
        listenerQueries += 1
        return listening
      }
    },
    onSessionWritten: (listener) => {
      sessionWritten = listener
      return () => {}
    },
    onStateWritten: () => () => {},
    onFocusedTabChanged: (listener) => snapshots.onActiveTabChanged(listener),
    onAgentStatusChanged: (listener) => {
      statusChanged = listener
      return () => {}
    },
    delayMs: 0
  })
  return {
    snapshots,
    records,
    emitted,
    stop,
    statusChanged: (change: PluginAgentStatusChange) => statusChanged(change),
    sessionWritten: () => sessionWritten(),
    listenerQueries: () => listenerQueries,
    focusReads: () => focusReads,
    setListening: (value: boolean) => {
      listening = value
    }
  }
}
