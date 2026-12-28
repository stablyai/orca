import type { z } from 'zod'
import {
  shortPluginBranchName,
  workspaceChangedPayloadSchema
} from '../../../../shared/plugins/events/plugin-events'
import type { PluginEventName } from '../../../../shared/plugins/manifest/plugin-manifest'
import { sliceAtCodeUnitLimit } from '../../../../shared/text/surrogate-safe-text-slice'
import {
  PLUGIN_TERMINAL_ID_MAX_LENGTH,
  PLUGIN_WORKSPACE_LABEL_MAX_LENGTH,
  PLUGIN_WORKSPACE_TERMINAL_LIMIT,
  type pluginWorkspaceContextSchema
} from '../../../../shared/plugins/workers/plugin-host-api'
import {
  PLUGIN_AGENT_LIST_LIMIT,
  PLUGIN_AGENT_TASK_TITLE_MAX,
  pluginAgentSessionIdSchema
} from '../../../../shared/plugins/workers/plugin-host-api-panel-methods'
import {
  PLUGIN_HOST_ID_MAX_LENGTH,
  pluginWorkspaceId
} from '../../../../shared/plugins/workers/plugin-host-api-workspace-methods'
import { parseWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import type { AgentStatusState } from '../../../../shared/agent-status/contracts/agent-status-types'
import { chatPaneKey } from '#shared/agent-session/view/chat-pane-address'
import type { PluginCapabilityKind } from '#shared/plugins/capabilities/plugin-capabilities'
import type { RuntimeTerminalSummary } from '../../../../shared/terminal/runtime/runtime-terminal-contracts'

/** One terminal of a workspace, as main's runtime lists it. */
export type PluginWorkspaceTerminal = {
  /** The terminal handle plugins call `terminalId`. */
  id: string
  title?: string
  /** `tabId:leafId`, which agent statuses carry. */
  paneKey?: string
  /** The pane an orphaned live terminal (one no window shows) last recorded; absent if unknown. */
  recordedPaneKey?: string
}

/** One terminal as the runtime's `listTerminals` returns it. */
export type PluginListedTerminal = Pick<
  RuntimeTerminalSummary,
  'handle' | 'title' | 'paneTitle' | 'recordedPaneKey'
> &
  Partial<Pick<RuntimeTerminalSummary, 'tabId' | 'leafId'>>

export function pluginWorkspaceTerminal(terminal: PluginListedTerminal): PluginWorkspaceTerminal {
  return {
    id: terminal.handle,
    title: pluginTerminalTitle(terminal),
    ...(terminal.tabId && terminal.leafId
      ? { paneKey: `${terminal.tabId}:${terminal.leafId}` }
      : {}),
    ...(terminal.recordedPaneKey ? { recordedPaneKey: terminal.recordedPaneKey } : {})
  }
}

/** One agent row from the hook server's status store (the fields plugins may see). */
export type PluginAgentStatusRow = {
  paneKey: string
  worktreeId?: string
  terminalHandle?: string
  state: AgentStatusState
  agentType?: string
  stateStartedAt: number
  providerSessionOnly?: boolean
  /** The SSH connection the pane runs on; null or absent on this machine. */
  connectionId?: string | null
  /** The agent's own session, which a resume names. */
  providerSession?: { id: string; transcriptPath?: string }
}

export type PluginWorkspaceContext = z.output<typeof pluginWorkspaceContextSchema>

/** The tab in front of a workspace: a terminal's focused pane (`tabId:leafId`), or a native chat. */
export type PluginActiveTab =
  | { type: 'terminal'; paneKey: string }
  | { type: 'agent-session'; sessionId: string }

/** What the context reports about the tab in front, beyond the workspace's own fields. */
export type PluginActiveTabInput = {
  tab: PluginActiveTab | null
  agentStatuses: readonly PluginAgentStatusRow[]
}

/** The capability `activeSessionId` needs: `agents.list` gives session ids only with it. */
const ACTIVE_SESSION_CAPABILITY: PluginCapabilityKind = 'agent:read'

type Context = { worktreeId: string; identityKey?: string; branch: string; displayName: string }

/** The session id a plugin may see: what `agent.resume` accepts, else none. */
export function pluginAgentSessionId(
  session: { id: string } | null | undefined
): string | undefined {
  const id = session?.id
  return id && pluginAgentSessionIdSchema.safeParse(id).success ? id : undefined
}

/** A pane's own name wins over the title its program sets. */
export function pluginTerminalTitle(terminal: {
  title: string | null
  paneTitle?: string
}): string | undefined {
  const title = (terminal.paneTitle ?? terminal.title ?? '').trim()
  return title ? sliceAtCodeUnitLimit(title, PLUGIN_WORKSPACE_LABEL_MAX_LENGTH) : undefined
}

/** The id `workspace.list` gives, or undefined when it exceeds the public bound. */
export function pluginListedWorkspaceId(row: {
  id: string
  identityKey?: string | null
}): string | undefined {
  const id = pluginWorkspaceId(row)
  return id.length <= PLUGIN_HOST_ID_MAX_LENGTH ? id : undefined
}

/**
 * What a frame (panel, editor) may see of a context: no raw workspace id, which embeds the
 * workspace's path. Only the path-free forms (`identity:`, `folder:`) reach frames.
 */
export function pluginFrameWorkspaceContext(
  context: PluginWorkspaceContext
): PluginWorkspaceContext {
  const id = context?.workspaceId
  if (!context || !id || id.startsWith('identity:') || parseWorkspaceKey(id)?.type === 'folder') {
    return context
  }
  const { workspaceId: _rawId, ...pathFree } = context
  return pathFree
}

/** An event payload as frames get it: `workspace.changed` without a raw workspace id. */
export function pluginFrameEventPayload(event: PluginEventName, payload: unknown): unknown {
  const changed = event === 'workspace.changed' && workspaceChangedPayloadSchema.safeParse(payload)
  return changed && changed.success
    ? { context: pluginFrameWorkspaceContext(changed.data.context) }
    : payload
}

/** What a plugin with these grants may see of a context: the session id only with `agent:read`. */
export function pluginGrantedWorkspaceContext(
  context: PluginWorkspaceContext,
  granted: readonly PluginCapabilityKind[] | null | undefined
): PluginWorkspaceContext {
  if (!context?.activeSessionId || granted?.includes(ACTIVE_SESSION_CAPABILITY)) {
    return context
  }
  const { activeSessionId: _gated, ...visible } = context
  return visible
}

/** An event payload as a plugin with these grants gets it. */
export function pluginGrantedEventPayload(
  event: PluginEventName,
  payload: unknown,
  granted: readonly PluginCapabilityKind[] | null | undefined
): unknown {
  const changed = event === 'workspace.changed' && workspaceChangedPayloadSchema.safeParse(payload)
  return changed && changed.success
    ? { context: pluginGrantedWorkspaceContext(changed.data.context, granted) }
    : payload
}

/** Only these public fields reach plugins; the id is the one `workspace.list` gives. */
export function projectPluginWorkspaceContext(
  context: Context | null,
  terminals: readonly PluginWorkspaceTerminal[],
  active?: PluginActiveTabInput
): PluginWorkspaceContext {
  if (!context) {
    return null
  }
  const workspaceId = pluginListedWorkspaceId({
    id: context.worktreeId,
    identityKey: context.identityKey
  })
  const listed = terminals
    .filter(({ id }) => id.length > 0 && id.length <= PLUGIN_TERMINAL_ID_MAX_LENGTH)
    .slice(0, PLUGIN_WORKSPACE_TERMINAL_LIMIT)
  const tab = active?.tab
  // Why: from the listed terminals only, so the id is always one a plugin can address.
  const activeTerminalId =
    tab?.type === 'terminal'
      ? listed.find((terminal) => terminal.paneKey === tab.paneKey)?.id
      : undefined
  const activeSessionId =
    tab && active
      ? activeAgentSessionId(
          context.worktreeId,
          tab,
          activeTerminalId,
          terminals,
          active.agentStatuses
        )
      : undefined
  return {
    ...(workspaceId ? { workspaceId } : {}),
    branch: sliceAtCodeUnitLimit(
      shortPluginBranchName(context.branch),
      PLUGIN_WORKSPACE_LABEL_MAX_LENGTH
    ),
    displayName: sliceAtCodeUnitLimit(context.displayName, PLUGIN_WORKSPACE_LABEL_MAX_LENGTH),
    terminals: listed.map(({ id, title }) => (title ? { id, title } : { id })),
    ...(activeTerminalId ? { activeTerminalId } : {}),
    ...(activeSessionId ? { activeSessionId } : {})
  }
}

/**
 * The session id `agents.list` gives the agent in the tab in front. Its rows are matched the way
 * `agents.list` ties them to a terminal, or by pane key for a pane it does not list or a chat.
 * The newest row with a session id wins, as `agents.list` lists newest first.
 */
function activeAgentSessionId(
  worktreeId: string,
  tab: PluginActiveTab,
  activeTerminalId: string | undefined,
  terminals: readonly PluginWorkspaceTerminal[],
  rows: readonly PluginAgentStatusRow[]
): string | undefined {
  const paneKey = tab.type === 'terminal' ? tab.paneKey : chatPaneKey(tab.sessionId)
  let newest: { at: number; sessionId: string } | undefined
  for (const row of rows) {
    if (row.worktreeId !== worktreeId || row.providerSessionOnly === true) {
      continue
    }
    const shown =
      row.paneKey === paneKey ||
      (activeTerminalId !== undefined && terminalForPane(terminals, row)?.id === activeTerminalId)
    const sessionId = shown ? pluginAgentSessionId(row.providerSession) : undefined
    if (sessionId && (!newest || row.stateStartedAt > newest.at)) {
      newest = { at: row.stateStartedAt, sessionId }
    }
  }
  return newest?.sessionId
}

/** The terminal an agent's pane is: by the handle its status names, else by the pane it shows,
 *  else by the pane it was restored for when exactly one terminal recorded that pane. */
export function terminalForPane(
  terminals: readonly PluginWorkspaceTerminal[],
  row: Pick<PluginAgentStatusRow, 'paneKey' | 'terminalHandle'>
): PluginWorkspaceTerminal | undefined {
  return (
    terminals.find((terminal) => terminal.id === row.terminalHandle) ??
    terminals.find((terminal) => terminal.paneKey === row.paneKey) ??
    soleRecordedClaimant(terminals, row.paneKey)
  )
}

function soleRecordedClaimant(
  terminals: readonly PluginWorkspaceTerminal[],
  paneKey: string
): PluginWorkspaceTerminal | undefined {
  const claimants = terminals.filter((terminal) => terminal.recordedPaneKey === paneKey)
  return claimants.length === 1 ? claimants[0] : undefined
}

/** `agents.list`: the focused workspace's agents, newest state first. */
export function projectPluginWorkspaceAgents(
  worktreeId: string,
  terminals: readonly PluginWorkspaceTerminal[],
  rows: readonly PluginAgentStatusRow[],
  readTaskTitles: () => ReadonlyMap<string, string> = () => new Map()
) {
  const listed = rows
    .filter((row) => row.worktreeId === worktreeId && row.providerSessionOnly !== true)
    .toSorted((a, b) => b.stateStartedAt - a.stateStartedAt)
    .slice(0, PLUGIN_AGENT_LIST_LIMIT)
  const taskTitles = listed.length > 0 ? readTaskTitles() : new Map<string, string>()
  return listed.map((row) => {
    const terminal = terminalForPane(terminals, row)
    const taskTitle = taskTitles.get(row.paneKey)
    return {
      terminalId: terminal?.id ?? null,
      title: terminal?.title ?? null,
      agent: row.agentType?.slice(0, 128) ?? null,
      state: row.state,
      stateStartedAt: row.stateStartedAt,
      sessionId: pluginAgentSessionId(row.providerSession) ?? null,
      // Only that it is a dispatched task, and its title: never the dispatch's own records.
      task:
        taskTitle === undefined
          ? null
          : { title: sliceAtCodeUnitLimit(taskTitle, PLUGIN_AGENT_TASK_TITLE_MAX) }
    }
  })
}
