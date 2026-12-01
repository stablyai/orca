// Start on an Up next suggestion that sends its ask: the suggestion stays listed, holding the send's
// operation id, until the bot's Chat holds the message, so a failed send can be tried again and a
// retried one replays the host's answer instead of sending twice.
import { mintAgentSessionOperationId } from '../runtime/orchestration/mailbox/structured-pointer/structured-pointer-operation-id'
import type { StructuredSessionTurnOutcome } from '../runtime/orchestration/turn-delivery/send-agent-turn'
import {
  resolve,
  type BotLookState,
  type ResolveOutcome,
  type StoredSuggestion
} from './bot-look-around-state'

export type StartClaim =
  | Exclude<ResolveOutcome, { ok: true }>
  /** Send the ask under `messageId`. */
  | { ok: true; suggestion: StoredSuggestion; messageId: string }
  /** Started now; the client drafts the ask. */
  | { ok: true; suggestion: StoredSuggestion; draft: true }

function withSuggestion(
  state: BotLookState,
  id: string,
  change: (entry: StoredSuggestion) => StoredSuggestion
): BotLookState {
  return {
    ...state,
    suggestions: state.suggestions.map((entry) => (entry.id === id ? change(entry) : entry))
  }
}

/** Without `send`, or for an idle item's suggestion (the owner's own manual step), it is started and
 *  drafted. A send already begun keeps its id, even once started or replaced, so a retry replays it. */
export function claimStart(
  state: BotLookState,
  id: string,
  send: boolean,
  now: number
): { state: BotLookState; outcome: StartClaim } {
  const entry = send ? state.suggestions.find((candidate) => candidate.id === id) : undefined
  if (entry?.startOperationId && entry.status !== 'dismissed') {
    return { state, outcome: { ok: true, suggestion: entry, messageId: entry.startOperationId } }
  }
  if (entry?.status === 'open' && entry.item === undefined) {
    const messageId = mintAgentSessionOperationId(now)
    const next = withSuggestion(state, id, (current) => ({
      ...current,
      startOperationId: messageId
    }))
    return { state: next, outcome: { ok: true, suggestion: entry, messageId } }
  }
  const resolved = resolve(state, id, 'started', now)
  return {
    state: resolved.state,
    outcome: resolved.outcome.ok ? { ...resolved.outcome, draft: true } : resolved.outcome
  }
}

/** Whether the Chat holds the message (`sent`), surely does not (`refused`: a retry sends anew), or
 *  may (`unknown`: a retry replays the same id). */
export function startDelivery(
  outcome: StructuredSessionTurnOutcome | null
): 'sent' | 'refused' | 'unknown' {
  if (outcome === null) {
    return 'unknown'
  }
  if (outcome.kind === 'refused') {
    return outcome.refusal.code === 'agent_session_operation_unknown' ? 'unknown' : 'refused'
  }
  return outcome.kind === 'sent' && outcome.submission?.dispatchState === 'rejected'
    ? 'refused'
    : 'sent'
}

/** Records how the send under `messageId` went; a later send under another id is left alone. */
export function settleStart(
  state: BotLookState,
  id: string,
  messageId: string,
  delivery: 'sent' | 'refused' | 'unknown',
  now: number
): BotLookState {
  const entry = state.suggestions.find((candidate) => candidate.id === id)
  if (entry?.startOperationId !== messageId || delivery === 'unknown') {
    return state
  }
  if (delivery === 'sent') {
    return entry.status === 'started'
      ? state
      : withSuggestion(state, id, (current) => ({ ...current, status: 'started', resolvedAt: now }))
  }
  if (entry.status === 'started') {
    return state
  }
  return withSuggestion(state, id, ({ startOperationId: _sent, ...current }) => current)
}
