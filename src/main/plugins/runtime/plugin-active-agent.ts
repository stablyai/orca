import {
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import type { RemoteLayoutSnapshotWorkspace } from '../../../shared/remote-runtime/session-graph/remote-layout-snapshot'
import type { WorkspaceSessionState } from '../../../shared/workspace-session/workspace-session-state-types'
import type { PluginActiveAgent } from '../workers/host-api/plugin-active-agent-projection'
import {
  pluginAgentSessionId,
  terminalForPane,
  type PluginAgentStatusRow,
  type PluginWorkspaceTerminal
} from '../workers/host-api/plugin-workspace-projection'
import { PLUGIN_ACTIVE_AGENT_NAME_MAX_LENGTH } from '../../../shared/plugins/workers/plugin-host-api-workspace-context'
import { resolvePluginFocusedTab, type PluginFocusedTab } from './plugin-focused-tab'

export type PluginActiveAgentSources = {
  /** The stored session of one host's partition (default: this machine). */
  getWorkspaceSession(hostId?: ExecutionHostId): WorkspaceSessionState | null | undefined
  /** The display-only layout a paired host last sent, for the pane facts its window lacks. */
  getRemoteLayoutSnapshotWorkspace?(
    environmentId: string,
    worktreeId: string
  ): RemoteLayoutSnapshotWorkspace | undefined
  agentStatuses(): readonly PluginAgentStatusRow[]
  /** A chat's /clear root, which is the id Orca addresses the conversation by. */
  canonicalChatSessionId(sessionId: string): string
  /** A chat's provider session id and agent, from the local conversation store. */
  readChat(sessionId: string): { providerSessionId: string | null; agent: string | null } | null
}

function boundedAgent(agent: string | null | undefined): string | null {
  return agent ? agent.slice(0, PLUGIN_ACTIVE_AGENT_NAME_MAX_LENGTH) || null : null
}

/**
 * `activeAgent` of the focused workspace: its focused tab's chat or terminal. Reads memory only, so
 * an unreachable paired host cannot stall it; what only that host knows comes from the layout the
 * desktop last received, and a chat's provider session from the local store, else null.
 */
export function resolvePluginActiveAgent(
  sources: PluginActiveAgentSources,
  input: { worktreeId: string; terminals: readonly PluginWorkspaceTerminal[] }
): PluginActiveAgent | null | undefined {
  // Why the local session's stamp: it names the host whose partition holds the focused workspace.
  const host = parseExecutionHostId(
    sources.getWorkspaceSession()?.activeWorkspaceExecutionHostId ?? undefined
  )
  const environmentId = host?.kind === 'runtime' ? host.environmentId : null
  const session = sources.getWorkspaceSession(environmentId ? host?.id : undefined)
  const tab = resolvePluginFocusedTab(session, [input.worktreeId])
  if (!tab) {
    return tab
  }
  const remote = environmentId
    ? sources.getRemoteLayoutSnapshotWorkspace?.(environmentId, input.worktreeId)
    : undefined
  return tab.kind === 'chat'
    ? chatActiveAgent(sources, tab, remote)
    : terminalActiveAgent(sources, tab, input, remote)
}

function chatActiveAgent(
  sources: PluginActiveAgentSources,
  tab: Extract<PluginFocusedTab, { kind: 'chat' }>,
  remote: RemoteLayoutSnapshotWorkspace | undefined
): PluginActiveAgent {
  const chat = sources.readChat(tab.sessionId)
  const remoteTab = remote?.tabs.find(
    (candidate) => candidate.type === 'agent-session' && candidate.sessionId === tab.sessionId
  )
  return {
    surface: 'chat',
    orcaSessionId: sources.canonicalChatSessionId(tab.sessionId) || null,
    providerSessionId: chat?.providerSessionId ?? null,
    terminalId: null,
    agent: boundedAgent(
      tab.agent ?? chat?.agent ?? (remoteTab?.type === 'agent-session' ? remoteTab.agent : null)
    )
  }
}

function terminalActiveAgent(
  sources: PluginActiveAgentSources,
  tab: Extract<PluginFocusedTab, { kind: 'terminal' }>,
  input: { worktreeId: string; terminals: readonly PluginWorkspaceTerminal[] },
  remote: RemoteLayoutSnapshotWorkspace | undefined
): PluginActiveAgent {
  const paneKey = tab.leafId ? `${tab.tabId}:${tab.leafId}` : null
  const terminal = paneKey
    ? terminalForPane(input.terminals, { paneKey })
    : soleTerminalOfTab(input.terminals, tab.tabId)
  const row = sources
    .agentStatuses()
    .filter(
      (candidate) =>
        candidate.worktreeId === input.worktreeId &&
        candidate.providerSessionOnly !== true &&
        (paneKey ? candidate.paneKey === paneKey : candidate.paneKey.startsWith(`${tab.tabId}:`))
    )
    .toSorted((a, b) => b.stateStartedAt - a.stateStartedAt)[0]
  const remoteStatus = remote?.tabs.find(
    (candidate) =>
      candidate.type === 'terminal' &&
      candidate.parentTabId === tab.tabId &&
      (tab.leafId === null || candidate.leafId === tab.leafId)
  )
  const status = remoteStatus?.type === 'terminal' ? remoteStatus.agentStatus : null
  return {
    surface: 'terminal',
    orcaSessionId: row?.orcaSessionId ?? status?.orcaSessionId ?? null,
    providerSessionId:
      pluginAgentSessionId(row?.providerSession ?? status?.providerSession) ?? null,
    terminalId: terminal?.id ?? null,
    agent: boundedAgent(row?.agentType ?? status?.agentType)
  }
}

function soleTerminalOfTab(
  terminals: readonly PluginWorkspaceTerminal[],
  tabId: string
): PluginWorkspaceTerminal | undefined {
  const matches = terminals.filter((terminal) => terminal.paneKey?.startsWith(`${tabId}:`))
  return matches.length === 1 ? matches[0] : undefined
}
