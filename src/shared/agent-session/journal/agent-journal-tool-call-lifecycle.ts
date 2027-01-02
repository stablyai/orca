// Persist interrupted calls as failed plus endedAs; older readers would misread a new state as success.

import type {
  AgentJournalItemBody,
  AgentJournalToolCallEnding,
  AgentJournalToolCallItem,
  AgentJournalToolCallState,
  AgentJournalTurnLifecycleState
} from './agent-session-journal-types'

export type AgentJournalToolCallLifecycle = AgentJournalToolCallState | 'interrupted'

/** Covers restoring `"startedAt"` and `"completedAt"` epoch-ms fields (~60 JSON bytes max; ~54 for current epoch ms). */
export const AGENT_JOURNAL_TOOL_TIMING_BYTES = 128

export function toolCallTimingReserveBytes(body: AgentJournalItemBody): number {
  return body.kind === 'tool-call' ? AGENT_JOURNAL_TOOL_TIMING_BYTES : 0
}

export function isLiveToolTiming(options: {
  recovered?: boolean
  liveToolTiming?: boolean
}): boolean {
  return !options.recovered && options.liveToolTiming !== false
}

/** How the turn or session around a still-running call ended. */
export type AgentJournalRunningCallEnd = Exclude<AgentJournalTurnLifecycleState, 'running'>

type ToolCallLifecycleFields = {
  state?: AgentJournalToolCallState
  endedAs?: AgentJournalToolCallEnding
}

/** Undefined when the lane reports no lifecycle, as legacy transcripts do. */
export function agentJournalToolCallLifecycle(
  call: ToolCallLifecycleFields
): AgentJournalToolCallLifecycle | undefined {
  return call.state === 'failed' && call.endedAs === 'interrupted' ? 'interrupted' : call.state
}

/** Proven owner/provider interruption, rather than the call's own failure or completion. */
export function interruptedAgentJournalToolCall(
  call: AgentJournalToolCallItem
): AgentJournalToolCallItem {
  return { ...call, state: 'failed', endedAs: 'interrupted' }
}

/** Only proven interruption changes failed to interrupted; retain unverified owner ends so later proof can find the call. */
export function endedRunningAgentJournalToolCall(
  call: AgentJournalToolCallItem,
  end: AgentJournalRunningCallEnd
): AgentJournalToolCallItem {
  if (end === 'interrupted') {
    return interruptedAgentJournalToolCall(call)
  }
  return end === 'unverifiable'
    ? { ...call, state: 'failed', endedAs: 'unverifiable' }
    : { ...call, state: 'failed' }
}

/** Only the host saw the call end, so a provider's own copy never names it. `completedAt` stays last, as saved. */
export function withSavedToolCallEnd(
  saved: AgentJournalItemBody | undefined,
  next: AgentJournalItemBody
): AgentJournalItemBody {
  return saved?.kind === 'tool-call' &&
    saved.completedAt !== undefined &&
    next.kind === 'tool-call' &&
    next.state !== 'running' &&
    next.completedAt === undefined
    ? { ...next, completedAt: saved.completedAt }
    : next
}

/** A call an unverified end closed: still waiting on a proof that its owner died. */
export function isUnverifiedEndAgentJournalToolCall(call: ToolCallLifecycleFields): boolean {
  return call.state === 'failed' && call.endedAs === 'unverifiable'
}

function finiteEpoch(value: number | undefined): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined
}

function toolCallWithTiming(
  body: AgentJournalToolCallItem,
  startedAt: number | undefined,
  completedAt: number | undefined
): AgentJournalToolCallItem {
  const { startedAt: _start, completedAt: _end, ...rest } = body
  return {
    ...rest,
    ...(startedAt !== undefined ? { startedAt } : {}),
    ...(completedAt !== undefined ? { completedAt } : {})
  }
}

/** Saved host stamps replace the candidate's, keeping item equality and merges blind to them. */
export function keepAgentJournalToolTiming(
  body: AgentJournalToolCallItem,
  saved: AgentJournalToolCallItem | undefined
): AgentJournalToolCallItem {
  return toolCallWithTiming(body, finiteEpoch(saved?.startedAt), finiteEpoch(saved?.completedAt))
}

/** Stamp first live start and observed end once on the host clock; history and recovery stay unstamped. */
export function stampHostObservedToolCallTiming(
  body: AgentJournalToolCallItem,
  previous: AgentJournalToolCallItem | undefined,
  at: number,
  liveObservation: boolean
): AgentJournalToolCallItem {
  const startedAt =
    finiteEpoch(previous?.startedAt) ??
    (liveObservation && !previous && body.state === 'running' ? finiteEpoch(at) : undefined)
  const completedAt =
    finiteEpoch(previous?.completedAt) ??
    (liveObservation &&
    previous?.state === 'running' &&
    (body.state === 'completed' || body.state === 'failed')
      ? finiteEpoch(at)
      : undefined)
  return toolCallWithTiming(body, startedAt, completedAt)
}

export function stampToolCallTiming(
  body: AgentJournalItemBody,
  previous: AgentJournalItemBody | undefined,
  at: number,
  liveObservation: boolean | { recovered?: boolean; liveToolTiming?: boolean }
): AgentJournalItemBody {
  const live =
    typeof liveObservation === 'boolean' ? liveObservation : isLiveToolTiming(liveObservation)
  return body.kind === 'tool-call'
    ? stampHostObservedToolCallTiming(
        body,
        previous?.kind === 'tool-call' ? previous : undefined,
        at,
        live
      )
    : body
}

export function keepToolCallTiming(
  body: AgentJournalItemBody,
  saved: AgentJournalItemBody | null | undefined
): AgentJournalItemBody {
  return body.kind === 'tool-call' && saved?.kind === 'tool-call'
    ? keepAgentJournalToolTiming(body, saved)
    : body
}
