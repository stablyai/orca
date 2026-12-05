import type { AgentSessionFailureFact } from './agent-session-failure'
import type { AgentSessionFailureSay } from './agent-session-failure-copy'
import type {
  AgentSessionFailureSurface,
  AgentSessionFailureWordsContext
} from './agent-session-failure-words'
import { agent } from './agent-session-attachment-failure-words'
import { formatUsageLimitResetClock } from './agent-session-usage-limit'

export function modelUnavailableSentence(
  context: AgentSessionFailureWordsContext,
  fact: AgentSessionFailureFact,
  _surface: AgentSessionFailureSurface,
  say: AgentSessionFailureSay
): string {
  const words = { ...agent(say, context), detail: fact.detail?.text ?? say('selectedModel') }
  return fact.agentUpdate
    ? say('modelUnavailableUpdate', { ...words, minimumVersion: fact.agentUpdate })
    : say('modelUnavailable', words)
}

/** A pause after a sign-in change: which part is not offered, and when it comes back if the agent said. */
export function selectionUnavailableSentence(
  context: AgentSessionFailureWordsContext,
  fact: AgentSessionFailureFact,
  _surface: AgentSessionFailureSurface,
  say: AgentSessionFailureSay
): string {
  const selection = fact.selection
  const detail = selection?.model ?? say('selectedModel')
  // A writer with no reader clock still names the reset it has, never "no reset time known".
  const when =
    selection?.resetsAt !== undefined
      ? (context.usageLimitReset?.(selection.resetsAt) ??
        formatUsageLimitResetClock(selection.resetsAt))
      : null
  if (selection?.which === 'effort' && selection.effort) {
    return when
      ? say('selectionEffortUnavailableUntil', { detail, option: selection.effort, when })
      : say('selectionEffortUnavailable', { detail, option: selection.effort })
  }
  return when
    ? say('selectionModelUnavailableUntil', { detail, when })
    : say('selectionModelUnavailable', { detail })
}

/** After a sign-in change: the model the agent now runs, read back. */
export function signInChangedModelSentence(
  _context: AgentSessionFailureWordsContext,
  fact: AgentSessionFailureFact,
  _surface: AgentSessionFailureSurface,
  say: AgentSessionFailureSay
): string {
  return say('signInChangedModel', { detail: fact.selection?.model ?? say('selectedModel') })
}

/** After a sign-in change the agent reported no model to read back. */
export function signInChangedModelUnconfirmedSentence(
  _context: AgentSessionFailureWordsContext,
  _fact: AgentSessionFailureFact,
  _surface: AgentSessionFailureSurface,
  say: AgentSessionFailureSay
): string {
  return say('signInChangedModelUnconfirmed')
}
