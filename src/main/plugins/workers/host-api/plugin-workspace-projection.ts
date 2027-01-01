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
  PLUGIN_AGENT_MODEL_ID_MAX,
  PLUGIN_AGENT_REASONING_EFFORT_MAX,
  PLUGIN_AGENT_TASK_TITLE_MAX,
  pluginAgentSessionIdSchema
} from '../../../../shared/plugins/workers/plugin-host-api-panel-methods'
import type { AgentSessionInfoSummary } from '#shared/agent-session/conversation-context/structured-agent-session-context-usage'
import { chatPaneKeySessionId } from '#shared/agent-session/view/chat-pane-address'
import { normalizeOptionalField } from '#shared/agent-status/contracts/agent-status-field-normalization'
import {
  PLUGIN_HOST_ID_MAX_LENGTH,
  pluginWorkspaceId
} from '../../../../shared/plugins/workers/plugin-host-api-workspace-methods'
import { parseWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import type { AgentStatusState } from '../../../../shared/agent-status/contracts/agent-status-types'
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
  model?: string
  stateStartedAt: number
  providerSessionOnly?: boolean
  /** The SSH connection the pane runs on; null or absent on this machine. */
  connectionId?: string | null
  /** The agent's own session, which a resume names. */
  providerSession?: { id: string; transcriptPath?: string }
}

export type PluginWorkspaceContext = z.output<typeof pluginWorkspaceContextSchema>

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

/** Only these public fields reach plugins; the id is the one `workspace.list` gives. */
export function projectPluginWorkspaceContext(
  context: Context | null,
  terminals: readonly PluginWorkspaceTerminal[]
): PluginWorkspaceContext {
  if (!context) {
    return null
  }
  const workspaceId = pluginListedWorkspaceId({
    id: context.worktreeId,
    identityKey: context.identityKey
  })
  return {
    ...(workspaceId ? { workspaceId } : {}),
    branch: sliceAtCodeUnitLimit(
      shortPluginBranchName(context.branch),
      PLUGIN_WORKSPACE_LABEL_MAX_LENGTH
    ),
    displayName: sliceAtCodeUnitLimit(context.displayName, PLUGIN_WORKSPACE_LABEL_MAX_LENGTH),
    terminals: terminals
      .filter(({ id }) => id.length > 0 && id.length <= PLUGIN_TERMINAL_ID_MAX_LENGTH)
      .slice(0, PLUGIN_WORKSPACE_TERMINAL_LIMIT)
      .map(({ id, title }) => (title ? { id, title } : { id }))
  }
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

function pluginModelId(value: string | null | undefined): string | null {
  const normalized = normalizeOptionalField(value, PLUGIN_AGENT_MODEL_ID_MAX)
  return normalized && normalized !== 'default' ? normalized : null
}

function pluginReasoningEffort(value: string | null | undefined): string | null {
  return normalizeOptionalField(value, PLUGIN_AGENT_REASONING_EFFORT_MAX) ?? null
}

/** `agents.list`: the focused workspace's agents, newest state first. */
export function projectPluginWorkspaceAgents(
  worktreeId: string,
  terminals: readonly PluginWorkspaceTerminal[],
  rows: readonly PluginAgentStatusRow[],
  readTaskTitles: () => ReadonlyMap<string, string> = () => new Map(),
  readChatSessionInfo: (sessionId: string) => AgentSessionInfoSummary | null = () => null
) {
  const listed = rows
    .filter((row) => row.worktreeId === worktreeId && row.providerSessionOnly !== true)
    .toSorted((a, b) => b.stateStartedAt - a.stateStartedAt)
    .slice(0, PLUGIN_AGENT_LIST_LIMIT)
  const taskTitles = listed.length > 0 ? readTaskTitles() : new Map<string, string>()
  return listed.map((row) => {
    const terminal = terminalForPane(terminals, row)
    const taskTitle = taskTitles.get(row.paneKey)
    const chatSessionId = chatPaneKeySessionId(row.paneKey)
    const chatInfo = chatSessionId ? readChatSessionInfo(chatSessionId) : null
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
          : { title: sliceAtCodeUnitLimit(taskTitle, PLUGIN_AGENT_TASK_TITLE_MAX) },
      modelId: pluginModelId(chatInfo?.modelId ?? row.model),
      reasoningEffort: pluginReasoningEffort(chatInfo?.reasoningEffort),
      contextUsage: chatInfo?.contextUsage ?? null
    }
  })
}
