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

/** A pause after a sign-in change: which part is not available, and until when only when the
 *  agent's own refusal said. The reader's clock words the time when it has one. */
export function selectionUnavailableSentence(
  context: AgentSessionFailureWordsContext,
  fact: AgentSessionFailureFact,
  _surface: AgentSessionFailureSurface,
  say: AgentSessionFailureSay
): string {
  const selection = fact.selection
  const detail = selection?.model ?? say('selectedModel')
  const reset =
    selection?.resetsAt !== undefined
      ? (context.usageLimitReset?.(selection.resetsAt) ??
        formatUsageLimitResetClock(selection.resetsAt))
      : null
  // "10:43 PM" never breaks across lines.
  const when = reset?.replace(/(\d) (?=\p{L})/gu, '$1\u00a0') ?? null
  if (selection?.which === 'effort' && selection.effort) {
    const option = selection.effort
    // The effort names the tier, so a listed name carrying one ("Gemini 4 Neon (High)") drops it.
    const family = detail.replace(/\s*\([^()]+\)$/, '') || detail
    return when
      ? say('selectionEffortUnavailableUntil', { detail: family, option, when })
      : say('selectionEffortUnavailable', { detail: family, option })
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
