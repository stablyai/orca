import type { AgentJournalTurnScope } from '#shared/agent-session/journal/agent-session-journal-turn-scope'
import type { ClaudeContextFacts } from '../../context-usage/claude-context-facts'
import type { ClaudeStructuredSessionEvent } from '../lifecycle/claude-structured-session-event'
import { journalClaudeFullAccessRefusal } from '../permissions/claude-full-access-refusal-notice'
import { journalClaudeAccountOverride } from '../startup/claude-account-override-notice'
import type { ClaudeOpenTurn } from '../turns/claude-open-turn'
import { isRootClaudeFrame } from '../turns/claude-turn-opening'
import {
  claudeRecord,
  claudeToolResultId,
  readClaudeMessageEnvelope
} from './claude-structured-item-translation'
import type { ClaudeJournalTranslatorDeps } from './claude-journal-translator-contract'

type ClaudeRootCycleObservationDeps = {
  context: Pick<ClaudeContextFacts, 'observe'>
  turn: Pick<
    ClaudeOpenTurn,
    | 'observeProviderCycleStart'
    | 'observeProviderCycleWork'
    | 'observeProviderCycleToolResult'
    | 'inputChoiceWorkObserved'
  >
  deps: ClaudeJournalTranslatorDeps
  turnScope: () => AgentJournalTurnScope
}

/** Observe root provider-cycle boundaries, context facts, and full-access refusal fallback. */
export function observeClaudeRootCycleFrame(
  event: Extract<ClaudeStructuredSessionEvent, { type: 'message' }>,
  { context, turn, deps, turnScope }: ClaudeRootCycleObservationDeps
): void {
  context.observe(event.message, event.observedAt ?? Date.now())
  // Root init starts a cycle; replays after root work fold into it, while task frames do not mark cycle work.
  if (!isRootClaudeFrame(event.message)) {
    return
  }
  if (event.message.type === 'system' && event.message.subtype === 'init') {
    turn.observeProviderCycleStart()
  } else if (
    event.startsTurn === true ||
    event.message.type === 'assistant' ||
    event.message.type === 'stream_event'
  ) {
    turn.observeProviderCycleWork()
    turn.inputChoiceWorkObserved ||=
      event.message.type !== 'assistant' ||
      event.message.is_api_error_message !== true ||
      event.startedSend != null
  } else if (
    event.message.type === 'user' &&
    readClaudeMessageEnvelope(event.message)?.content.some((part) =>
      claudeToolResultId(claudeRecord(part))
    )
  ) {
    turn.observeProviderCycleToolResult()
  }
  // Checked on every root frame: an approved plan settles the fallback without a new init.
  journalClaudeFullAccessRefusal(deps, turnScope)
  journalClaudeAccountOverride(deps)
}
