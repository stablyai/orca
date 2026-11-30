import { readAgentSessionFailureFact } from '../../shared/agent-session/failures/agent-session-failure'
import { sanitizeCrashReportString } from '../../shared/crash-reporting/crash-report-redaction'
import type { AutomationRunFailureCodeFields } from '../../shared/automations/history/automation-run-failure-copy'
import type { BotTurnEnd } from './bot-run-turn-watch'

// Claude names no model when it has none to name; the run page then says "The selected model".
const UNNAMED_MODEL = 'this model'
const MAX_MODEL_CHARS = 120

/** The code a run gets when its agent could not use its model, in its turn or before any turn. */
export function botRunModelFailure(
  ended: Extract<BotTurnEnd, { outcome: unknown }>
): AutomationRunFailureCodeFields {
  const failure = ended.failure ?? readAgentSessionFailureFact(ended.refusal)
  if (failure?.kind !== 'modelUnavailable') {
    return {}
  }
  // Provider-derived: redact and keep one short line, as the run record shows it.
  const model = sanitizeCrashReportString(failure.detail?.text ?? '')
    .replace(/[\p{Cc}\p{Cf}]/gu, ' ')
    .trim()
    .slice(0, MAX_MODEL_CHARS)
  return {
    errorCode: 'agentModelUnavailable',
    ...(model && model !== UNNAMED_MODEL ? { errorParams: { model } } : {})
  }
}
