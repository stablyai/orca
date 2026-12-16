import type { AgentCompletionStatusSnapshot } from './agent-completion-coordinator-types'

function isFiniteTurnCompletedAt(value: number | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

export function completionIdentityFor(
  state: string,
  agentType: string | undefined,
  timestamp: number
): string {
  return [state, agentType ?? '', String(Math.trunc(timestamp))].join(':')
}

function parseDoneIdentity(identity: string): { agent: string; timestamp: string } | null {
  const first = identity.indexOf(':')
  const last = identity.lastIndexOf(':')
  if (first <= 0 || last <= first || identity.slice(0, first) !== 'done') {
    return null
  }
  return { agent: identity.slice(first + 1, last), timestamp: identity.slice(last + 1) }
}

/** Two completion identities name one end. Done identities also match when one omits the agent:
 *  a row first seen without a host stamp, then stamped at the same time, is the same end. */
export function sameCompletionIdentity(
  left: string | null | undefined,
  right: string | null | undefined
): boolean {
  if (!left || !right) {
    return false
  }
  if (left === right) {
    return true
  }
  const a = parseDoneIdentity(left)
  const b = parseDoneIdentity(right)
  return Boolean(
    a && b && a.timestamp === b.timestamp && (!a.agent || !b.agent || a.agent === b.agent)
  )
}

export function hookCompletionIdentity(payload: AgentCompletionStatusSnapshot): string | null {
  // State clocks can remain pinned across turns/done restatements; host turn-end stamps distinguish actual completions.
  const namedByHostTurnEnd =
    !isFiniteTurnCompletedAt(payload.turnCompletedAt) &&
    payload.state === 'done' &&
    isFiniteTurnCompletedAt(payload.turnEndedAt)
  const timestamp = isFiniteTurnCompletedAt(payload.turnCompletedAt)
    ? payload.turnCompletedAt
    : namedByHostTurnEnd
      ? payload.turnEndedAt
      : payload.stateStartedAt
  if (typeof timestamp !== 'number' || !Number.isFinite(timestamp)) {
    return null
  }
  // Why: the host's turn-end stamp alone names the end; a restatement that omits the agent is the
  // same end, not a second one to announce.
  return completionIdentityFor(
    payload.state,
    namedByHostTurnEnd ? undefined : payload.agentType,
    timestamp
  )
}

function sameDoneSegment(
  earlier: AgentCompletionStatusSnapshot,
  next: AgentCompletionStatusSnapshot
): boolean {
  return (
    earlier.state === 'done' &&
    next.state === 'done' &&
    earlier.stateStartedAt !== undefined &&
    earlier.stateStartedAt === next.stateStartedAt
  )
}

/** A restatement of one host-stamped turn end: the newer row's content (reply text, verdict) wins, but an
 *  agent the earlier row named is kept when the restatement omits it. */
export function mergeSameHookEnd(
  earlier: AgentCompletionStatusSnapshot | null,
  next: AgentCompletionStatusSnapshot
): AgentCompletionStatusSnapshot {
  // Why: only a host turn-end stamp proves one end; stamp-less rows (older hosts, local agents)
  // sharing a pinned state clock may be different turns, so their content must not mix.
  if (
    !earlier ||
    !sameDoneSegment(earlier, next) ||
    next.turnEndedAt === undefined ||
    earlier.turnEndedAt !== next.turnEndedAt
  ) {
    return next
  }
  const agentType = next.agentType ?? earlier.agentType
  return { ...earlier, ...next, ...(agentType ? { agentType } : {}) }
}

/** A later end on the same done segment (a re-entered Stop) keeps its own content; only the agent
 *  the earlier end named carries over when this one omits it. */
export function carryHookAgent(
  earlier: AgentCompletionStatusSnapshot | null,
  next: AgentCompletionStatusSnapshot
): AgentCompletionStatusSnapshot {
  if (next.agentType || !earlier?.agentType || !sameDoneSegment(earlier, next)) {
    return next
  }
  return { ...next, agentType: earlier.agentType }
}
