/** Which chat a sheet request belongs to; a request never crosses into another binding. */
export type SubagentTranscriptBinding = {
  paneKey: string
  /** `structuredChatTranscriptIdentity`: source (host, worktree, tab), agent and session. */
  sessionKey: string
  epoch: string | null
}

/** One worktree-list tap, named by its pane intent so a redelivery is an echo. */
export type SubagentTranscriptRequest = {
  intentId: string
  childId: string
  /** The pane the tap targeted; null when the route named none. */
  paneKey: string | null
}

export type SubagentTranscriptState =
  | { kind: 'idle'; lastIntentId: string | null }
  | { kind: 'waiting'; request: SubagentTranscriptRequest; lastIntentId: string }
  | {
      kind: 'open'
      childId: string
      binding: SubagentTranscriptBinding
      /** The route intent that opened it; null for an in-chat tap. */
      intentId: string | null
      lastIntentId: string | null
    }
  /** Terminal for its request: the consumer shows the unavailable toast once, then acknowledges. */
  | { kind: 'unavailable'; request: SubagentTranscriptRequest; lastIntentId: string }

export type SubagentTranscriptEvent =
  /** A route request arrived; the newest intent supersedes any earlier one. */
  | { type: 'request'; request: SubagentTranscriptRequest }
  /** The current chat's rows changed. `settled` is true once a ready read could hold the child. */
  | {
      type: 'rows'
      binding: SubagentTranscriptBinding
      drawable: ReadonlySet<string>
      settled: boolean
    }
  /** An in-chat tap (group row or nested parent link). */
  | { type: 'open'; childId: string; binding: SubagentTranscriptBinding }
  | { type: 'close' }
  /** The consumer showed the unavailable toast for this intent. */
  | { type: 'acknowledge'; intentId: string }

/** A worktree child with no proven transcript id: its tap opens the parent and reports unavailable at once. */
export const UNPROVEN_SUBAGENT_ID = '\u0000unproven'

export const SUBAGENT_TRANSCRIPT_IDLE: SubagentTranscriptState = {
  kind: 'idle',
  lastIntentId: null
}

/** Pure transition; the only place sheet-open state changes. */
export function subagentTranscriptReducer(
  state: SubagentTranscriptState,
  event: SubagentTranscriptEvent
): SubagentTranscriptState {
  switch (event.type) {
    case 'request':
      if (event.request.intentId === state.lastIntentId) {
        return state
      }
      return {
        kind: event.request.childId === UNPROVEN_SUBAGENT_ID ? 'unavailable' : 'waiting',
        request: event.request,
        lastIntentId: event.request.intentId
      }
    case 'rows':
      return reduceRows(state, event)
    case 'open':
      if (
        state.kind === 'unavailable' ||
        (state.kind === 'open' &&
          state.intentId === null &&
          state.childId === event.childId &&
          sameBinding(state.binding, event.binding))
      ) {
        return state
      }
      return {
        kind: 'open',
        childId: event.childId,
        binding: event.binding,
        intentId: null,
        lastIntentId: state.lastIntentId
      }
    case 'close':
      return state.kind === 'open' || state.kind === 'waiting'
        ? { kind: 'idle', lastIntentId: state.lastIntentId }
        : state
    case 'acknowledge':
      return state.kind === 'unavailable' && state.request.intentId === event.intentId
        ? { kind: 'idle', lastIntentId: state.lastIntentId }
        : state
  }
}

function reduceRows(
  state: SubagentTranscriptState,
  event: Extract<SubagentTranscriptEvent, { type: 'rows' }>
): SubagentTranscriptState {
  const { binding, drawable, settled } = event
  if (state.kind === 'waiting') {
    const { request } = state
    // Keep waiting for the pane the tap targeted.
    if (request.paneKey !== null && request.paneKey !== binding.paneKey) {
      return state
    }
    if (drawable.has(request.childId)) {
      return {
        kind: 'open',
        childId: request.childId,
        binding,
        intentId: request.intentId,
        lastIntentId: state.lastIntentId
      }
    }
    return settled ? { kind: 'unavailable', request, lastIntentId: state.lastIntentId } : state
  }
  if (state.kind === 'open') {
    if (!sameBinding(state.binding, binding)) {
      return { kind: 'idle', lastIntentId: state.lastIntentId }
    }
    return settled && !drawable.has(state.childId)
      ? { kind: 'idle', lastIntentId: state.lastIntentId }
      : state
  }
  return state
}

function sameBinding(a: SubagentTranscriptBinding, b: SubagentTranscriptBinding): boolean {
  return a.paneKey === b.paneKey && a.sessionKey === b.sessionKey && a.epoch === b.epoch
}
