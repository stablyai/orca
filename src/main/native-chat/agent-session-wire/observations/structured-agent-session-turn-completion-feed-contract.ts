// The completion feed's subscriber, session and dependency shapes, and its request marks.

import type { ChatStateReader } from './chat-turn-running'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionTurnCompletionEvent } from '../../../../shared/agent-session/view/agent-session-turn-completion-wire'
import type { StructuredAttentionState } from '../../../../shared/agent-session/view/agent-session-attention'
import type { AgentChildWorkLivenessCandidate } from '../../../../shared/agent-status/child-work/agent-status-child-work-liveness'
import type { StructuredAgentSessionLatestRequest } from '../../../../shared/agent-session/requests/structured-agent-session-latest-request'
import type { AgentSessionJournal } from '../../agent-session-journal/journal-store'
import type { StructuredAgentSessionStatusState } from './structured-agent-session-status-journal-projection'

export type StructuredAgentSessionTurnCompletionSubscriber = {
  id: string
  /** When set, only this session's completions, prompts and callbacks reach this subscriber. */
  sessionId?: string
  emit: (event: AgentSessionTurnCompletionEvent) => void
  /** Older clients misread prompt arms, so delivery requires opt-in. */
  includePrompts?: boolean
  /** Also hears an end live work holds, when it ends, and not again when it is announced. */
  includeHeld?: boolean
  /** In-process reconciliation on restore and prompt removal. */
  onState?: (state: StructuredAttentionState) => void
  /** The session closed; a turn it was running ends with no completion. */
  onClosed?: (sessionId: string) => void
  /** Every status observation, before any filtering: whether its lead turn runs now. */
  onObserved?: (sessionId: string, running: boolean) => void
  /** Given a reader of a chat's status as its journal stands now (null when not loaded here). */
  readsState?: (read: ChatStateReader) => void
}

export type CompletionFeedCursor = { epoch: string; sequence: number }

export type CompletionFeedSession = {
  journal: Pick<AgentSessionJournal, 'cursor'>
  params: { location: AgentSessionRecord['location'] }
}

export type StructuredAgentSessionTurnCompletionFeedDeps = {
  sessions: ReadonlyMap<string, CompletionFeedSession>
  now: () => number
  /** Reuse this commit’s status projection so events identify the request shown in the row. */
  readStatusState: (
    sessionId: string,
    journal?: AgentSessionJournal
  ) => Promise<StructuredAgentSessionStatusState | null>
  readChildWork: (sessionId: string) => readonly AgentChildWorkLivenessCandidate[] | undefined
  /** The person's Skip on the chat's async questions, saved on its record. */
  readAsyncQuestionsSkippedThrough?: (sessionId: string) => string | undefined
}

export type RequestMark = Pick<StructuredAgentSessionLatestRequest, 'kind' | 'id'>

/** A send the pause refused before it reached the agent: it ran no turn of its own. */
export const pausedRefusal = (
  request: StructuredAgentSessionLatestRequest,
  state: StructuredAgentSessionStatusState
) =>
  request.kind === 'refused-send' &&
  state.turnFailure?.kind === 'selectionUnavailableAfterSignInChange'

export const sameMark = (a: RequestMark | null, b: RequestMark) =>
  a?.kind === b.kind && a.id === b.id

export function settledMark(
  request: StructuredAgentSessionLatestRequest | null
): RequestMark | null {
  return request && request.turnState !== 'running' ? { kind: request.kind, id: request.id } : null
}
