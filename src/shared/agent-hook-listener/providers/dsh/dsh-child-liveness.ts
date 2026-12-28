import {
  normalizeAgentStatusPayload,
  type ParsedAgentStatusPayload
} from '../../../agent-status/contracts/agent-status-types'
import {
  agentChildWorkLiveness,
  type AgentChildWorkLiveness
} from '../../../agent-status/child-work/agent-status-child-work-liveness'
import { foldAgentLeadStatus } from '../../../agent-status/lifecycle/agent-lead-status-fold'
import { parseHookEnvelope } from '../../hook-envelope'
import type { HookListenerState } from '../../listener-state'

// A child whose SubagentStop is lost must not hold the lead pane open forever.
export const DSH_CHILD_INACTIVITY_LIMIT_MS = 45 * 60 * 1000
// Even a child with an open tool must eventually expire if it crashed without PostToolUse/SubagentStop.
export const DSH_CHILD_OPEN_TOOL_INACTIVITY_LIMIT_MS = 4 * 60 * 60 * 1000

export function dshChildWorkLiveness(
  state: HookListenerState,
  paneKey: string,
  now: number
): AgentChildWorkLiveness {
  const running = state.dshPaneStateByPaneKey.get(paneKey)?.runningChildren
  if (!running || running.size === 0) {
    return agentChildWorkLiveness([])
  }
  // Stop counting quiet children without removing them so a later hook from a slow call counts again.
  for (const entry of running.values()) {
    const limit =
      entry.openTools > 0 ? DSH_CHILD_OPEN_TOOL_INACTIVITY_LIMIT_MS : DSH_CHILD_INACTIVITY_LIMIT_MS
    if (now - entry.lastSeenAt < limit) {
      return agentChildWorkLiveness([{ kind: 'agent' }])
    }
  }
  return agentChildWorkLiveness([])
}

/** Latest child-liveness expiry timestamp for a DSH pane held working solely by background children. */
export function dshChildLivenessDeadline(
  state: HookListenerState,
  paneKey: string
): number | undefined {
  const previous = state.lastStatusByPaneKey.get(paneKey)
  if (
    previous?.payload.agentType !== 'dsh' ||
    previous.providerSessionOnly ||
    previous.payload.state !== 'working' ||
    previous.payload.mainAgent?.state !== 'done'
  ) {
    return undefined
  }
  const running = state.dshPaneStateByPaneKey.get(paneKey)?.runningChildren
  if (!running || running.size === 0) {
    return undefined
  }
  let deadline: number | undefined
  for (const entry of running.values()) {
    const limit =
      entry.openTools > 0 ? DSH_CHILD_OPEN_TOOL_INACTIVITY_LIMIT_MS : DSH_CHILD_INACTIVITY_LIMIT_MS
    const entryDeadline = entry.lastSeenAt + limit
    deadline = deadline === undefined ? entryDeadline : Math.max(deadline, entryDeadline)
  }
  return deadline
}

/** Settles a DSH lead pane held open solely for background children once none remain live. */
export function settleHeldDshLeadStatus(
  state: HookListenerState,
  paneKey: string,
  now = Date.now()
): ParsedAgentStatusPayload | null {
  const previous = state.lastStatusByPaneKey.get(paneKey)
  if (
    previous?.payload.agentType !== 'dsh' ||
    previous.providerSessionOnly ||
    previous.payload.state !== 'working' ||
    previous.payload.mainAgent?.state !== 'done'
  ) {
    return null
  }
  const resolution = foldAgentLeadStatus({
    leadState: 'done',
    childWorkLiveness: dshChildWorkLiveness(state, paneKey, now)
  })
  if (resolution.stateName !== 'done') {
    return null
  }
  return normalizeAgentStatusPayload({
    state: 'done',
    prompt: previous.payload.prompt,
    agentType: 'dsh',
    lastAssistantMessage: previous.payload.lastAssistantMessage,
    lastAssistantMessageIsToolOutput: previous.payload.lastAssistantMessageIsToolOutput
  })
}

/** Pane of an ignored DSH child hook so the host can refresh its child-liveness expiry deadline. */
export function dshHookPaneKey(
  state: HookListenerState,
  body: unknown,
  env: string
): string | undefined {
  return parseHookEnvelope(state, 'dsh', body, env)?.paneKey
}
