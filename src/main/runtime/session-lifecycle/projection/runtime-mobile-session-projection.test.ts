import { expect, it, vi } from 'vitest'
import { committingSpawn } from '../../terminal/layout/bind-first-pane.test-fixture'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import type { AgentStatusEntry } from '#shared/agent-status/contracts/agent-status-types'
import type { RuntimeMobileSessionSnapshotTab } from '#shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import {
  setupTerminals,
  WORKTREE_ID
} from '../../terminal/layout/orca-runtime-layout-owner-start-fixture'
import { projectRuntimeMobileSessionTabs } from './runtime-mobile-session-projection'
import { withStructuredChatStatus } from './runtime-mobile-structured-tab-status'
import { titleStructuredConversationTabs } from '../../session-tabs/chat/structured-conversation-tab-title'

function projectTabs(
  tabs: RuntimeMobileSessionSnapshotTab[],
  hookRows: AgentStatusIpcPayload[] = []
) {
  return projectRuntimeMobileSessionTabs(
    {
      worktree: 'wt-1',
      publicationEpoch: 'epoch-1',
      snapshotVersion: 1,
      activeGroupId: null,
      activeTabId: tabs[0].id,
      activeTabType: tabs[0].type,
      tabs
    },
    {
      tabs: new Map(),
      leaves: new Map(),
      ptysById: new Map(),
      getPtyAvailability: () => null,
      isSessionTitlePublisher: () => false,
      getLiveBrowserTabs: () => new Map(),
      isRendererOwnedMobileBrowserTab: () => false,
      getProviderSessionRows: () => hookRows,
      getProviderSessionSnapshot: () => hookRows,
      getStatusRows: () => hookRows,
      getLeafKey: (tabId, leafId) => `${tabId}:${leafId}`,
      findPty: () => null,
      getRetainedStatus: () => null,
      getTrackedTitle: () => null,
      getUntypedLaunchSessionOptions: () => undefined,
      getTitleDisplayClear: () => null,
      issuePtyHandle: () => 'unused',
      recordPty: () => {
        throw new Error('no PTY to record')
      },
      buildPtyStatus: () => ({}),
      sanitizeGroups: (groups) => groups,
      pruneGroupLayout: (layout) => layout ?? null,
      collectTabIds: (tabs) => new Set(tabs.map((tab) => tab.id))
    }
  ).tabs
}

function projectAgentStatus(
  agentStatus: AgentStatusEntry,
  hookRow: AgentStatusIpcPayload
): AgentStatusEntry | null | undefined {
  const [tab] = projectTabs(
    [
      {
        type: 'terminal',
        id: 'tab-1',
        parentTabId: 'tab-1',
        leafId: 'pane:1',
        title: 'Claude Code',
        launchAgent: 'claude',
        agentStatus,
        isActive: true
      }
    ],
    [hookRow]
  )
  return tab?.type === 'terminal' ? tab.agentStatus : undefined
}

it('replaces the shared-host marker together with the session a newer hook row names', () => {
  const hookRow: AgentStatusIpcPayload = {
    paneKey: 'tab-1:1',
    connectionId: null,
    agentType: 'claude',
    state: 'working',
    prompt: '',
    stateStartedAt: 2_000,
    receivedAt: 2_000,
    providerSession: { key: 'session_id', id: 'attached' },
    executionHost: 'shared',
    orcaSessionId: 'orca-attached'
  }
  const status: AgentStatusEntry = {
    state: 'working',
    prompt: '',
    updatedAt: 1_000,
    stateStartedAt: 1_000,
    paneKey: 'tab-1:1',
    stateHistory: [],
    agentType: 'claude',
    worktreeId: 'wt-1'
  }

  const shared = projectAgentStatus(status, hookRow)
  expect(shared).toEqual({
    ...status,
    providerSession: { key: 'session_id', id: 'attached' },
    executionHost: 'shared',
    orcaSessionId: 'orca-attached'
  })

  const local = projectAgentStatus(shared ?? status, {
    ...hookRow,
    receivedAt: 3_000,
    providerSession: { key: 'session_id', id: 'local' },
    executionHost: undefined,
    orcaSessionId: undefined
  })
  expect(local).toEqual({ ...status, providerSession: { key: 'session_id', id: 'local' } })
})

it('preserves switched structured chat tab.agent across stale hook status and projects live provider on titling', () => {
  const id = 'agent-session:sess-1'
  const tab = {
    type: 'agent-session' as const,
    id,
    sessionId: 'sess-1',
    agent: 'antigravity' as const,
    title: 'Antigravity',
    isActive: true
  }
  const hook: AgentStatusIpcPayload = {
    paneKey: id,
    worktreeId: 'wt-1',
    connectionId: null,
    agentType: 'claude',
    state: 'working',
    prompt: '',
    stateStartedAt: 2_000,
    receivedAt: 2_000
  }
  const withStatus = withStructuredChatStatus(tab, 'wt-1', () => [hook])
  expect([withStatus.agent, withStatus.chatStatus?.state]).toEqual(['antigravity', 'working'])
  const retitle = (s: Parameters<typeof titleStructuredConversationTabs>[0]) =>
    titleStructuredConversationTabs(
      s,
      () => null,
      () => ({ forked: false, agent: 'antigravity' })
    )
  const s0 = { worktree: 'wt-1', publicationEpoch: 'epoch-1', snapshotVersion: 1 }
  const s1 = { activeGroupId: null, activeTabId: id, activeTabType: 'agent-session' as const }
  const retitled = retitle({
    ...s0,
    ...s1,
    tabs: [{ ...tab, agent: 'claude', title: 'Claude Code' }]
  })
  expect(retitled.tabs[0]).toMatchObject({ agent: 'antigravity', title: 'Antigravity Chat' })
  const unchanged = retitle(retitled)
  expect([unchanged, unchanged.tabs[0]]).toEqual([retitled, retitled.tabs[0]])
  expect(unchanged === retitled && unchanged.tabs[0] === retitled.tabs[0]).toBe(true)
})

it('spells out a chat pin either way, so an unpin reaches other clients', () => {
  const chat = { type: 'agent-session' as const, agent: 'codex' as const, title: 'Chat' }
  const tabs = projectTabs([
    { ...chat, id: 'chat-1', sessionId: 's1', isActive: true },
    { ...chat, id: 'chat-2', sessionId: 's2', isActive: false, isPinned: true }
  ])
  expect(tabs).toMatchObject([
    { id: 'chat-1', isPinned: false },
    { id: 'chat-2', isPinned: true }
  ])
})

it('publishes the custom CLI on the live terminal only until its command finishes', async () => {
  const { runtime } = await setupTerminals(0)
  const selector = `id:${WORKTREE_ID}`
  const terminal = await runtime.parts.launches.createTerminal(selector, {
    command: 'orbit-cli',
    env: { ORCA_CUSTOM_CLI_AGENT_ID: 'orbit' }
  })
  const published = async () => (await runtime.parts.tabs.listMobileSessionTabs(selector)).tabs[0]
  expect(await published()).toMatchObject({
    status: 'ready',
    terminal: terminal.handle,
    customCliAgentId: 'orbit'
  })
  runtime.parts.ingestion.onPtyData(terminal.ptyId!, '\x1b]133;C\x07orbit\x1b]133;D;0\x07', 1)
  await expect.poll(published).not.toHaveProperty('customCliAgentId')
  const shell = await published()
  expect(shell).toMatchObject({ status: 'ready', terminal: terminal.handle })
})

it.each(['fresh', 'cached'])(
  'keeps a custom CLI through nested marks with a %s foreground name at exit',
  async (name) => {
    const { runtime } = await setupTerminals(0)
    const selector = `id:${WORKTREE_ID}`
    let foreground = 'orbit-cli'
    runtime.parts.ptyHost.setPtyController({
      spawn: committingSpawn(runtime, async () => ({ id: 'nested' })),
      write: () => true,
      kill: () => true,
      getForegroundProcess: async () => foreground
    })
    await runtime.parts.launches.createTerminal(selector, {
      command: 'orbit-cli',
      env: { ORCA_CUSTOM_CLI_AGENT_ID: 'orbit' }
    })
    const current = async () => (await runtime.parts.tabs.listMobileSessionTabs(selector)).tabs[0]
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      runtime.parts.ingestion.onPtyData('nested', '\x1b]133;C\x07nested\x1b]133;D;0\x07', 1)
      await vi.advanceTimersByTimeAsync(1_100)
      expect(await current()).toMatchObject({ customCliAgentId: 'orbit' })
      if (name === 'fresh') {
        foreground = 'zsh'
      }
      runtime.parts.ingestion.onPtyData('nested', '\x1b]133;D;0\x07', 2)
      await vi.advanceTimersByTimeAsync(0)
      if (name === 'cached') {
        expect(await current()).toMatchObject({ customCliAgentId: 'orbit' })
        foreground = 'zsh'
        await vi.advanceTimersByTimeAsync(1_100)
      }
      expect(await current()).not.toHaveProperty('customCliAgentId')
    } finally {
      vi.useRealTimers()
    }
  }
)

it('does not resurrect a custom CLI that finished before its spawn reply', async () => {
  const { runtime } = await setupTerminals(0)
  const selector = `id:${WORKTREE_ID}`
  const bind = committingSpawn(runtime, async () => ({ id: 'early' }))
  runtime.parts.ptyHost.setPtyController({
    spawn: async (args) => {
      runtime.parts.ingestion.onPtyData('early', '\x1b]133;C\x07orbit\x1b]133;D;0\x07', 1)
      return bind(args)
    },
    write: () => true,
    kill: () => true,
    getForegroundProcess: async () => null
  })
  const terminal = await runtime.parts.launches.createTerminal(selector, {
    command: 'orbit-cli',
    env: { ORCA_CUSTOM_CLI_AGENT_ID: 'orbit' }
  })
  const [shell] = (await runtime.parts.tabs.listMobileSessionTabs(selector)).tabs
  expect(shell).toMatchObject({ status: 'ready', terminal: terminal.handle })
  expect(shell).not.toHaveProperty('customCliAgentId')
})
