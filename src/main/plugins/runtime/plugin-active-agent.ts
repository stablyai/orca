import { parseExecutionHostId, type ExecutionHostId } from '#shared/execution-host/execution-host'
import type { RemoteLayoutSnapshotWorkspace } from '#shared/remote-runtime/session-graph/remote-layout-snapshot'
import type { PublishedWorkspaceLayout } from '#shared/workspace-layout/published-layout/workspace-layout-published'
import { toHostSessionTabId } from '#shared/workspace-layout/terminal-surface-id'
import type { PureClientTabSelection } from '#shared/workspace-session/pure-client-desktop-overlay'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import { PLUGIN_ACTIVE_AGENT_NAME_MAX_LENGTH } from '#shared/plugins/workers/plugin-host-api-workspace-context'
import type {
  PluginActiveAgent,
  PluginActiveAgentResolution
} from '../workers/host-api/plugin-active-agent-projection'
import {
  pluginAgentSessionId,
  terminalForPane,
  type PluginAgentStatusRow,
  type PluginWorkspaceTerminal
} from '../workers/host-api/plugin-workspace-projection'
import {
  resolvePluginFocusedTab,
  resolvePluginFocusedTabFromPublishedLayout,
  type PluginFocusedTab
} from './plugin-focused-tab'

export type PureClientRemoteFocusRead = {
  readonly isPureClient: boolean
  readonly layout?: PublishedWorkspaceLayout
  readonly tabSelection?: PureClientTabSelection
  /** Its last session tab frame, which alone names the agents its terminals run. */
  readonly tabFrame?: RemoteLayoutSnapshotWorkspace
}

export type PluginActiveAgentSources = {
  /** The stored session of one host's partition (default: this machine). */
  getWorkspaceSession(hostId?: ExecutionHostId): WorkspaceSessionState | null | undefined
  /** The display-only layout a paired host last sent, for the pane facts its window lacks. */
  getRemoteLayoutSnapshotWorkspace?(
    environmentId: string,
    worktreeId: string
  ): RemoteLayoutSnapshotWorkspace | undefined
  /** Live layout and tab selection for a `layout.remoteClient.v1` paired server. */
  readPureClientRemoteFocus?(environmentId: string, worktreeId: string): PureClientRemoteFocusRead
  /** This runtime's live active row of a workspace; undefined while it publishes none. */
  readLiveFocusedTab?(worktreeId: string): PluginFocusedTab | null | undefined
  agentStatuses(): readonly PluginAgentStatusRow[]
  /** A chat's /clear root, which is the id Orca addresses the conversation by. */
  canonicalChatSessionId(sessionId: string): string
  /** A chat's provider session id and agent, from the local conversation store. */
  readChat(sessionId: string): { providerSessionId: string | null; agent: string | null } | null
}

function boundedAgent(agent: string | null | undefined): string | null {
  return agent ? agent.slice(0, PLUGIN_ACTIVE_AGENT_NAME_MAX_LENGTH) || null : null
}

/** The focused tab as the host's own layout names its terminal: a paired host's tabs are mirrored
 *  here under an encoded id, while its layout snapshot keeps the server's. */
function hostTerminalTabId(tabId: string): string {
  return toHostSessionTabId(tabId).split('::')[0] ?? tabId
}

/**
 * `activeAgent` of the focused workspace: its focused tab's chat or terminal. Reads memory only, so
 * an unreachable paired host cannot stall it. A workspace this runtime publishes is read from its
 * live rows, since the stored session trails a click; otherwise from the stored session of the host
 * the workspace was resolved on. What only a paired host knows comes from the layout the desktop
 * last received, and a chat's provider session from the local store, else null.
 */
export function resolvePluginActiveAgent(
  sources: PluginActiveAgentSources,
  input: {
    worktreeId: string
    hostId?: ExecutionHostId | null
    terminals: readonly PluginWorkspaceTerminal[]
  }
): PluginActiveAgentResolution {
  const host = parseExecutionHostId(input.hostId ?? undefined)
  const environmentId = host?.kind === 'runtime' ? host.environmentId : null
  const pure = environmentId
    ? sources.readPureClientRemoteFocus?.(environmentId, input.worktreeId)
    : undefined
  const tab = focusedTab(sources, input.worktreeId, host, pure)
  const environment = environmentId ? { environmentId } : {}
  if (!tab) {
    return { activeAgent: tab, target: environment }
  }
  const remote = pure?.isPureClient
    ? pure.tabFrame
    : environmentId
      ? sources.getRemoteLayoutSnapshotWorkspace?.(environmentId, input.worktreeId)
      : undefined
  return tab.kind === 'chat'
    ? {
        activeAgent: chatActiveAgent(sources, tab, remote),
        target: { sessionId: tab.sessionId, ...environment }
      }
    : {
        activeAgent: terminalActiveAgent(
          // Such a host's panes keep their own ids, so a twin workspace's rows here would match them.
          pure?.isPureClient ? [] : sources.agentStatuses(),
          tab,
          input,
          remote
        ),
        target: { tabId: tab.tabId, leafId: tab.leafId, ...environment }
      }
}

function focusedTab(
  sources: PluginActiveAgentSources,
  worktreeId: string,
  host: ReturnType<typeof parseExecutionHostId>,
  pure: PureClientRemoteFocusRead | undefined
): PluginFocusedTab | null | undefined {
  if (host?.kind === 'runtime') {
    if (pure?.isPureClient) {
      return resolvePluginFocusedTabFromPublishedLayout(pure.layout, pure.tabSelection)
    }
    // Why no local fallback: a twin workspace on this machine must not lend its tabs.
    return resolvePluginFocusedTab(sources.getWorkspaceSession(host.id), [worktreeId])
  }
  const live = sources.readLiveFocusedTab?.(worktreeId)
  if (live !== undefined) {
    return live
  }
  const partitions = host?.kind === 'ssh' ? [host.id, undefined] : [undefined]
  for (const partition of partitions) {
    const stored = resolvePluginFocusedTab(sources.getWorkspaceSession(partition), [worktreeId])
    if (stored !== undefined) {
      return stored
    }
  }
  return undefined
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
    // A tab keeps the agent it opened with; the conversation follows a switch inside the chat.
    agent: boundedAgent(
      chat?.agent ?? tab.agent ?? (remoteTab?.type === 'agent-session' ? remoteTab.agent : null)
    )
  }
}

function terminalActiveAgent(
  statuses: readonly PluginAgentStatusRow[],
  tab: Extract<PluginFocusedTab, { kind: 'terminal' }>,
  input: { worktreeId: string; terminals: readonly PluginWorkspaceTerminal[] },
  remote: RemoteLayoutSnapshotWorkspace | undefined
): PluginActiveAgent {
  if (tab.ambiguousSplit) {
    return {
      surface: 'terminal',
      orcaSessionId: null,
      providerSessionId: null,
      terminalId: null,
      agent: null
    }
  }
  const paneKey = tab.leafId ? `${tab.tabId}:${tab.leafId}` : null
  const terminal = paneKey
    ? terminalForPane(input.terminals, { paneKey })
    : soleTerminalOfTab(input.terminals, tab.tabId)
  const tabRows = statuses.filter(
    (candidate) =>
      candidate.worktreeId === input.worktreeId &&
      candidate.providerSessionOnly !== true &&
      (paneKey ? candidate.paneKey === paneKey : candidate.paneKey.startsWith(`${tab.tabId}:`))
  )
  // Why: with no known focused pane, a tab of several panes names no one agent, here or on its host.
  const rows = paneKey || new Set(tabRows.map((row) => row.paneKey)).size <= 1 ? tabRows : []
  const row = rows.toSorted((a, b) => b.stateStartedAt - a.stateStartedAt)[0]
  const hostTabId = hostTerminalTabId(tab.tabId)
  const remotePanes = (remote?.tabs ?? []).filter(
    (candidate) =>
      candidate.type === 'terminal' &&
      candidate.parentTabId === hostTabId &&
      (tab.leafId === null || candidate.leafId === tab.leafId)
  )
  const remotePane = remotePanes.length === 1 ? remotePanes[0] : undefined
  const status = remotePane?.type === 'terminal' ? remotePane.agentStatus : null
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
