import { hookOutcomeRowBody } from '../../../../shared/agent-session/journal/agent-session-hook-outcome'
import type { AgentJournalPlainStatusItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  claudeRecord,
  claudeText,
  type ClaudeMessageEnvelope
} from './claude-structured-item-translation'

// Claude injects a blocking Stop hook's reason as a meta user turn; exit-2 hooks prefix it with their command.
const STOP_HOOK_FEEDBACK = /^Stop hook feedback:\n/
// /goal injects a check-in naming the objective instead when its check is deferred or the turn ended early.
const GOAL_CHECK_IN = /^Goal check-in: \u00ab([\s\S]*?)\u00bb is still active(?:, and |\. )/u

/** The reason on the check-in's header line ("Evaluation has been deferred for 89 min because …"),
 *  or null. With `objective`, only that goal's check-in matches. */
export function claudeGoalCheckInReason(text: string, objective?: string): string | null {
  const header = GOAL_CHECK_IN.exec(text)
  if (!header || (objective !== undefined && header[1] !== objective)) {
    return null
  }
  const [line = ''] = text.slice(header[0].length).split('\n', 1)
  const reason = line.trim().replace(/[:.]$/u, '')
  return reason ? `${reason.charAt(0).toUpperCase()}${reason.slice(1)}.` : null
}

/** The row for Claude's injected Stop-hook feedback text, or null for any other text. */
export function claudeStopHookFeedbackRow(text: string): AgentJournalPlainStatusItem | null {
  const checkIn = claudeGoalCheckInReason(text)
  if (checkIn) {
    return hookOutcomeRowBody('sent-back', [checkIn])
  }
  if (!STOP_HOOK_FEEDBACK.test(text)) {
    return null
  }
  const reason = text.replace(STOP_HOOK_FEEDBACK, '').replace(/^\[[^\]\n]+\]: /gm, '')
  return hookOutcomeRowBody('sent-back', [reason])
}

/** The same row from a root-agent envelope; it continues the turn, so importers must not treat it as a prompt. */
export function claudeEnvelopeStopHookFeedbackRow(
  envelope: ClaudeMessageEnvelope
): AgentJournalPlainStatusItem | null {
  const [part] = envelope.content
  const text = claudeText(claudeRecord(part)?.text)
  return envelope.isInjectedUserTurn &&
    envelope.parentToolUseId === null &&
    envelope.content.length === 1 &&
    text
    ? claudeStopHookFeedbackRow(text)
    : null
}
