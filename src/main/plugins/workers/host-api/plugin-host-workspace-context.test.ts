import { expect, it } from 'vitest'
import { chatPaneKey } from '#shared/agent-session/view/chat-pane-address'
import type { PluginCapabilityKind } from '#shared/plugins/capabilities/plugin-capabilities'
import type { RuntimeMobileSessionTabsSnapshot } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import { pluginActiveTab } from '../../runtime/plugin-active-tab'
import type { PluginHostServices } from './plugin-host-method-bindings'
import { executePluginHostCall } from './plugin-host-methods'
import type { PluginAgentStatusRow } from './plugin-workspace-projection'

const LEFT = '11111111-1111-4111-8111-111111111111'
const RIGHT = '22222222-2222-4222-8222-222222222222'

function snapshot(front: 'right-pane' | 'chat'): RuntimeMobileSessionTabsSnapshot {
  return {
    worktree: 'wt',
    publicationEpoch: 'e1',
    snapshotVersion: 1,
    activeGroupId: 'g1',
    activeTabId: front === 'chat' ? 'chat-tab' : `surface-${RIGHT}`,
    activeTabType: front === 'chat' ? 'agent-session' : 'terminal',
    tabGroups: [
      {
        id: 'g1',
        activeTabId: front === 'chat' ? 'chat-tab' : 'split',
        tabOrder: ['split', 'chat-tab']
      }
    ],
    tabs: [
      // One terminal tab split in two; the right pane has focus.
      ...[LEFT, RIGHT].map((leafId) => ({
        type: 'terminal' as const,
        id: `surface-${leafId}`,
        title: 'zsh',
        parentTabId: 'split',
        leafId,
        isActive: front === 'right-pane' && leafId === RIGHT
      })),
      {
        type: 'agent-session' as const,
        id: 'chat-tab',
        title: 'Chat',
        sessionId: 'orca-chat-1',
        agent: 'claude',
        isActive: front === 'chat'
      }
    ]
  }
}

const rows: PluginAgentStatusRow[] = [
  {
    paneKey: `split:${RIGHT}`,
    worktreeId: 'wt',
    state: 'working',
    stateStartedAt: 2,
    providerSession: { id: 'claude-in-terminal' }
  },
  {
    paneKey: chatPaneKey('orca-chat-1'),
    worktreeId: 'wt',
    state: 'done',
    stateStartedAt: 1,
    providerSession: { id: 'claude-in-chat' }
  }
]

function services(
  front: 'right-pane' | 'chat',
  agentRows: PluginAgentStatusRow[]
): PluginHostServices {
  return {
    resolveActiveWorktreeContext: async () => ({
      worktreeId: 'wt',
      branch: 'main',
      displayName: 'repo'
    }),
    listWorktreeTerminals: async () => [
      { id: 'term-left', paneKey: `split:${LEFT}` },
      { id: 'term-right', paneKey: `split:${RIGHT}` }
    ],
    readActiveTab: () => pluginActiveTab(snapshot(front)),
    listAgentStatuses: () => agentRows,
    sendTerminalText: async () => ({ accepted: false }),
    dispatchPluginNotification: async () => ({ delivered: false }),
    storage: { get: () => undefined, set: () => ({ ok: true }), delete: () => {}, keys: () => [] },
    secrets: {
      get: () => ({ ok: true, value: null }),
      set: () => ({ ok: true }),
      delete: () => {},
      protection: () => 'unavailable'
    },
    settings: { getAll: () => ({}), set: () => ({ ok: true }) }
  }
}

async function readContext(
  front: 'right-pane' | 'chat',
  grantedCapabilities: PluginCapabilityKind[],
  agentRows = rows
): Promise<unknown> {
  const outcome = await executePluginHostCall({
    pluginId: 'test.plugin',
    method: 'workspace.readContext',
    params: {},
    surface: 'worker',
    grantedCapabilities,
    services: services(front, agentRows)
  })
  return outcome.ok ? outcome.value : outcome
}

const workspace = {
  workspaceId: 'wt',
  branch: 'main',
  displayName: 'repo',
  terminals: [{ id: 'term-left' }, { id: 'term-right' }]
}

it('reports the focused pane and the session in front, the session only with agent:read', async () => {
  expect(await readContext('right-pane', ['workspace:read', 'agent:read'])).toEqual({
    ...workspace,
    activeTerminalId: 'term-right',
    activeSessionId: 'claude-in-terminal'
  })
  // Why: session ids are agent data; workspace:read alone must not reveal them.
  expect(await readContext('right-pane', ['workspace:read'])).toEqual({
    ...workspace,
    activeTerminalId: 'term-right'
  })
})

it('reports a native chat in front by the session agents.list gives it, with no terminal', async () => {
  expect(await readContext('chat', ['workspace:read', 'agent:read'])).toEqual({
    ...workspace,
    activeSessionId: 'claude-in-chat'
  })
  expect(await readContext('chat', ['workspace:read'])).toEqual(workspace)
})

it('reports no session in front from an agent whose status names another terminal', async () => {
  // A pane move can give the left terminal's agent the right pane's key between the reads of the
  // terminal list and the agent rows; agents.list still ties the agent to the left terminal.
  const moved: PluginAgentStatusRow[] = [{ ...rows[0], terminalHandle: 'term-left' }]
  expect(await readContext('right-pane', ['workspace:read', 'agent:read'], moved)).toEqual({
    ...workspace,
    activeTerminalId: 'term-right'
  })
})
