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

export const SUBAGENT_TRANSCRIPT_IDLE: SubagentTranscriptState = {
  kind: 'idle',
  lastIntentId: null
}

/** Pure transition; the only place sheet-open state changes. */
export function subagentTranscriptReducer(
  state: SubagentTranscriptState,
  event: SubagentTranscriptEvent
): SubagentTranscriptState {
  // Contract stub (T05); T07 replaces this body.
  void event
  return state
}
