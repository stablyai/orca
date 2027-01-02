import {
  normalizeAgentStatusPayload,
  type AgentStatusPayload
} from '../../../agent-status/contracts/agent-status-types'
import { foldAgentLeadStatus } from '../../../agent-status/lifecycle/agent-lead-status-fold'
import { failedMainAgentStatus } from '../../../agent-status/lifecycle/main-agent-status'
import { readPathFromKeys } from '../../../agent-session/lifecycle/agent-session-resume'
import type { AgentHookEventPayload } from '../../listener-event'
import type { HookListenerState } from '../../listener-state'
import {
  deriveFallbackToolInputPreview,
  deriveToolInputPreview,
  readString
} from '../../tool-input-preview'

import {
  isVibeRootSessionId,
  isVibeSessionDirectory
} from '../../../agent-session/lifecycle/resume/vibe-resume-locator'

const MAX_CHILDREN_PER_PANE = 256

/** Only a native session_start identifies a fork, which also has a parent, as the pane's new root.
 *  `hostToken` is the launch token the host spawned the pane with, when it recorded one. */
export function vibeTerminalEventName(
  hook: Record<string, unknown>,
  previous: AgentHookEventPayload | undefined,
  token: string | undefined,
  replay: boolean | undefined,
  hostToken?: string
): string | null {
  const id = readString(hook, 'session_id')
  const event = hook.hook_event_name
  if (
    !token ||
    !id ||
    (hostToken !== undefined && token !== hostToken) ||
    !readString(hook, 'cwd')?.startsWith('/') ||
    !isVibeSessionDirectory(hook.transcript_path, id)
  ) {
    return null
  }
  const shown = previous?.source === 'mistral-vibe' ? previous : undefined
  const owner = shown?.launchToken === token ? shown.providerSession : undefined
  if (isVibeRootSessionId(id)) {
    const opensTurn = event === 'pre_agent' && hook.input_kind === 'user'
    if (owner?.id !== id) {
      // Spooled hooks are history: they may restore an empty pane, never displace its owner.
      if (replay && shown) {
        return null
      }
      if (owner && event !== 'session_start') {
        // A user turn before its session_start: vibe run again in this shell, or a fork's first turn.
        if (
          !opensTurn ||
          (hook.parent_session_id !== null && hook.parent_session_id !== owner.id)
        ) {
          return null
        }
      } else if (
        !owner &&
        event !== 'session_start' &&
        (hook.parent_session_id !== null || (shown && !opensTurn))
      ) {
        // Without a host record, another launch's status yields only to an opening event.
        return null
      }
    } else if (
      event !== 'session_start' &&
      owner.transcriptPath !== `${hook.transcript_path}/CURRENT`
    ) {
      return null
    }
    if (event === 'session_start') {
      return (hook.parent_session_id === null ||
        (typeof hook.parent_session_id === 'string' &&
          isVibeRootSessionId(hook.parent_session_id))) &&
        typeof hook.source === 'string' &&
        ['startup', 'resume', 'clear', 'fork'].includes(hook.source)
        ? event
        : null
    }
    switch (event) {
      case 'pre_agent':
        return opensTurn ? event : 'internal_turn_start'
      case 'pre_llm':
        return 'model_call'
      case 'pre_tool':
      case 'post_tool':
        return event
      case 'notification':
        return typeof hook.notification_type === 'string' &&
          ['approval_requested', 'question_asked', 'turn_completed', 'turn_failed'].includes(
            hook.notification_type
          )
          ? hook.notification_type
          : null
      default:
        return null
    }
  }
  // Child hooks can restate only their admitted local parent in the same account and launch.
  if (
    replay ||
    !/^child-[0-9a-f]{24}$/.test(id) ||
    !owner ||
    hook.parent_session_id !== owner.id ||
    owner.transcriptPath !== `${hook.transcript_path.slice(0, -id.length)}${owner.id}/CURRENT`
  ) {
    return null
  }
  if (event === 'pre_agent' || event === 'pre_tool') {
    return 'child_turn_start'
  }
  if (event === 'post_agent') {
    return 'child_turn_end'
  }
  return null
}

function withChildWork(payload: AgentStatusPayload) {
  const lead = payload.mainAgent?.state ?? payload.state
  const { stateName } = foldAgentLeadStatus({
    leadState: lead,
    childWorkLiveness: payload.subagents?.some((child) => child.state === 'working')
      ? 'working'
      : null
  })
  return normalizeAgentStatusPayload({
    ...payload,
    state: stateName,
    mainAgent:
      payload.mainAgent ??
      (lead !== stateName ? { state: lead, stateStartedAt: Date.now() } : undefined)
  })
}

export function normalizeVibeTerminalEvent(
  state: HookListenerState,
  paneKey: string,
  event: unknown,
  token: unknown,
  hook: Record<string, unknown>
) {
  const last = state.lastStatusByPaneKey.get(paneKey)
  const previous = last?.source === 'mistral-vibe' && last.launchToken === token ? last : undefined
  if (event === 'child_turn_start' || event === 'child_turn_end') {
    if (!previous || previous.providerSession?.id !== hook.parent_session_id) {
      return null
    }
    const id = readString(hook, 'session_id')!
    let children = previous.payload.subagents ?? []
    const before = children.find((child) => child.id === id)
    if (!before && event === 'child_turn_end') {
      return null
    }
    if (!before && children.length >= MAX_CHILDREN_PER_PANE) {
      const idle = children.find((child) => child.state === 'idle')
      if (!idle) {
        return null
      }
      children = children.filter((child) => child !== idle)
    }
    const child = {
      id,
      state: event === 'child_turn_end' ? ('idle' as const) : ('working' as const),
      startedAt: before?.startedAt ?? Date.now(),
      agentType: readString(hook, 'agent_name') ?? before?.agentType,
      description: readString(hook, 'prompt') ?? before?.description
    }
    return withChildWork({
      ...previous.payload,
      sessionBoundary: undefined,
      subagents: before
        ? children.map((item) => (item.id === id ? child : item))
        : [...children, child]
    })
  }
  const directory = readString(hook, 'transcript_path')
  if (!directory) {
    return null
  }
  const same =
    previous &&
    previous.providerSession?.id === hook.session_id &&
    previous.providerSession?.transcriptPath === `${directory}/CURRENT`
      ? previous.payload
      : undefined
  // A startup hook can arrive after pre_agent; it must not finish that turn.
  if (event === 'session_start' && same) {
    if (previous?.providerSession?.cwd === readPathFromKeys(hook, ['cwd'])) {
      return null
    }
    // Resumed from another folder: the row still refreshes the cwd, keeping an open turn's status.
    if (same.state !== 'done') {
      return { ...same, sessionBoundary: undefined }
    }
  }
  // A denied tool runs no post_tool: the main agent's next model call ends the wait.
  if (event === 'model_call' && (same?.mainAgent?.state ?? same?.state) !== 'waiting') {
    return null
  }
  const finished = event === 'turn_completed' || event === 'turn_failed'
  const waiting = event === 'approval_requested' || event === 'question_asked'
  const tool = readString(hook, 'tool_name')
  const result =
    event === 'post_tool'
      ? (readString(hook, 'tool_error') ?? readString(hook, 'tool_output_text'))
      : undefined
  return withChildWork({
    agentType: 'mistral-vibe',
    state: event === 'session_start' || finished ? 'done' : waiting ? 'waiting' : 'working',
    sessionBoundary: event === 'session_start' || undefined,
    prompt: event === 'pre_agent' ? (readString(hook, 'prompt') ?? '') : (same?.prompt ?? ''),
    toolName: tool,
    toolInput: tool
      ? (deriveToolInputPreview(tool, hook.tool_input) ??
        deriveFallbackToolInputPreview(hook.tool_input))
      : undefined,
    lastAssistantMessage: result,
    lastAssistantMessageIsToolOutput: result ? true : undefined,
    subagents: same?.subagents,
    mainAgent: event === 'turn_failed' ? failedMainAgentStatus() : undefined
  })
}
