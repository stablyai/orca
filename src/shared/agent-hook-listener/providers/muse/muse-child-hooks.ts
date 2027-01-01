import {
  agentChildWorkLiveness,
  type AgentChildWorkLiveness
} from '../../../agent-status/child-work/agent-status-child-work-liveness'
import type { AgentStatusState } from '../../../agent-status/contracts/agent-status-types'
import { readString } from '../../tool-input-preview'
import type { MuseApproval, MusePaneState } from './muse-pane-state'
import { museIdCreatedAt } from './muse-session-log'

// Reminders use role names (skill-reminder); spawned children use UUIDs.
const SPAWNED_CHILD_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
// Why: a child whose SubagentStop is lost must not hold the row forever.
const CHILD_INACTIVITY_LIMIT_MS = 10 * 60 * 1000

function readStartedChild(pane: MusePaneState, hookPayload: Record<string, unknown>) {
  const sessionId =
    readString(hookPayload, 'child_session_id') ?? readString(hookPayload, 'session_id')
  const agentId = readString(hookPayload, 'subagent_id')
  const spawned = agentId !== undefined && SPAWNED_CHILD_ID.test(agentId)
  const childId = spawned ? agentId : sessionId
  if (childId && sessionId) {
    pane.childIds.set(childId, childId)
    pane.childIds.set(sessionId, childId)
  }
  return { childId, spawned }
}

function museHookKey(eventName: unknown, hookPayload: Record<string, unknown>): string {
  return [
    eventName,
    readString(hookPayload, 'turn_id'),
    readString(hookPayload, 'subagent_id'),
    readString(hookPayload, 'tool_use_id')
  ].join(':')
}

/** True when the transcript poll is replaying the child hook the row was last built from. */
export function isMuseChildPollReplay(
  pane: MusePaneState,
  eventName: unknown,
  hookPayload: Record<string, unknown>
): boolean {
  return museHookKey(eventName, hookPayload) === pane.publishedChildHook
}

/** True when the pane's row may be built from this child's hook. */
export function publishMuseChildHook(
  pane: MusePaneState,
  eventName: unknown,
  hookPayload: Record<string, unknown>
): boolean {
  // A 1.3 child's hook names its own session, which must not become the pane's.
  if (pane.childIds.has(readString(hookPayload, 'session_id') ?? '')) {
    return false
  }
  pane.publishedChildHook = museHookKey(eventName, hookPayload)
  return true
}

/** True when the row must be rebuilt: the child started after the main agent's turn was shown as done. */
export function startMuseChild(
  pane: MusePaneState,
  hookPayload: Record<string, unknown>,
  mustRebuild: boolean
): boolean {
  if (isMuseChildPollReplay(pane, 'SubagentStart', hookPayload)) {
    return true
  }
  const { childId, spawned } = readStartedChild(pane, hookPayload)
  if (!childId || !spawned) {
    return false
  }
  pane.runningChildren.set(childId, { lastHookAt: Date.now() })
  return mustRebuild
}

export function stopMuseChild(pane: MusePaneState, hookPayload: Record<string, unknown>): void {
  const { childId } = readStartedChild(pane, hookPayload)
  const child = childId ? pane.runningChildren.get(childId) : undefined
  if (!childId || !child) {
    return
  }
  if (!child.inWorkflow && pane.mainAgent?.outcome === 'cancellation') {
    // Muse does not wake an interrupted main agent.
    pane.runningChildren.delete(childId)
    return
  }
  // Why: no hook marks a workflow's end or the main agent's wake, which can think for long before its first hook.
  child.stopped = true
  child.approval = undefined
  child.lastHookAt = Date.now()
}

/** Retires children that stopped before `before`, whose results the main agent now has. */
export function retireStoppedMuseChildren(pane: MusePaneState, before = Infinity): void {
  for (const [childId, child] of pane.runningChildren) {
    if (child.stopped && child.lastHookAt < before) {
      pane.runningChildren.delete(childId)
    }
  }
}

/** Retires stopped children once the main agent took another step, or finished a run started after they stopped. */
export function noteMuseMainHook(
  pane: MusePaneState,
  eventName: unknown,
  hookPayload: Record<string, unknown>,
  state: AgentStatusState
): void {
  const key = museHookKey(eventName, hookPayload)
  const isPollReplay = key === pane.lastMainHook?.key
  const turnId = readString(hookPayload, 'turn_id')
  pane.lastMainHook = { key, turnId }
  // The poll now replays this hook; a child's Notifications share one key, so its next one is not a replay.
  pane.publishedChildHook = undefined
  // An answered question sends no hook, but the run takes another step.
  const answered = pane.mainAgent?.state === 'waiting' && state !== 'waiting'
  if (!answered && (eventName === 'Stop' || eventName === 'StopFailure')) {
    // Muse starts another run for a child that stopped during this one's last step.
    retireStoppedMuseChildren(pane, museIdCreatedAt(turnId) ?? 0)
  } else if (answered || !isPollReplay) {
    retireStoppedMuseChildren(pane)
  }
}

/** The child this hook belongs to, or undefined for the main agent's own hooks. */
export function museChildOfHook(
  pane: MusePaneState,
  hookPayload: Record<string, unknown>
): string | undefined {
  const sessionId = readString(hookPayload, 'session_id')
  const turnId = readString(hookPayload, 'turn_id')
  const agentId = readString(hookPayload, 'agent_id')
  // Muse 1.5 children report the parent's session_id and name themselves by agent_id.
  if (agentId && agentId !== sessionId) {
    if (turnId) {
      // A workflow agent's Notification carries only this turn_id.
      pane.childIds.set(turnId, agentId)
    }
    return agentId
  }
  const known = (turnId && pane.childIds.get(turnId)) ?? (sessionId && pane.childIds.get(sessionId))
  // Muse 1.3 children reuse session_id as turn_id, including after a listener restart loses SubagentStart.
  return known || (turnId === sessionId ? sessionId : undefined)
}

/** Records a child's hook. True when the row must be rebuilt from it instead of ignoring it. */
export function applyMuseChildHook(
  pane: MusePaneState,
  childId: string,
  eventName: unknown,
  hookPayload: Record<string, unknown>,
  mustRebuild: boolean
): boolean {
  const isPollReplay = isMuseChildPollReplay(pane, eventName, hookPayload)
  let child = pane.runningChildren.get(childId)
  let approvalSettled = false
  if (eventName === 'Notification') {
    if (hookPayload.notification_type !== 'permission_prompt') {
      return false
    }
    if (child?.approval) {
      child.approvalVisible = true
    } else if (!isPollReplay) {
      return false
    }
  } else if (!isPollReplay) {
    // Why: its SubagentStart can be lost, or it can outlive an interrupt or the inactivity limit.
    if (
      !child &&
      hookPayload.session_id !== pane.endedSessionId &&
      SPAWNED_CHILD_ID.test(childId) &&
      readString(hookPayload, 'agent_id')
    ) {
      child = { lastHookAt: 0 }
      pane.runningChildren.set(childId, child)
    }
    if (!child) {
      return false
    }
    child.lastHookAt = Date.now()
    child.stopped = false
    child.inWorkflow = readString(hookPayload, 'agent_type') === 'workflow-subagent'
    if (eventName === 'PermissionRequest') {
      child.approval = {
        toolName: readString(hookPayload, 'tool_name'),
        toolInput: hookPayload.tool_input
      }
      child.approvalVisible = false
    } else if (eventName !== 'PreToolUse' || child.approvalVisible) {
      // A refused call sends no hook, so a new call after the prompt appeared is what settles it.
      approvalSettled = child.approval !== undefined && child.approvalVisible === true
      child.approval = undefined
    }
    if (!mustRebuild && !approvalSettled) {
      return false
    }
  }
  return true
}

/** Muse's approval prompt holds the keyboard, so a submitted prompt proves none is open. */
export function hideMuseChildApprovals(pane: MusePaneState): void {
  for (const child of pane.runningChildren.values()) {
    child.approvalVisible = false
  }
}

/** The approval prompt a child is showing the user, if any. */
export function museChildApproval(pane: MusePaneState): MuseApproval | undefined {
  for (const child of pane.runningChildren.values()) {
    if (child.approval && child.approvalVisible) {
      return child.approval
    }
  }
  return undefined
}

/** Spawned children outlive the main agent's turn; Muse wakes the main agent when they finish. */
export function museChildWorkLiveness(pane: MusePaneState, now: number): AgentChildWorkLiveness {
  const children: { kind: 'agent'; state: 'waiting' | 'working' }[] = []
  for (const [childId, child] of pane.runningChildren) {
    const waiting = child.approval !== undefined && child.approvalVisible === true
    // A person can take longer than the limit to answer.
    if (!waiting && now - child.lastHookAt >= CHILD_INACTIVITY_LIMIT_MS) {
      pane.runningChildren.delete(childId)
    } else {
      children.push({ kind: 'agent', state: waiting ? 'waiting' : 'working' })
    }
  }
  return agentChildWorkLiveness(children)
}
