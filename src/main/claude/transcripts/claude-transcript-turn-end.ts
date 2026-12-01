import { claudeRecord } from '../structured/journal/claude-structured-item-translation'
import { claudeMessageWithoutSyntheticText } from '../structured/journal/claude-internal-message-content'

/** Where Claude's transcript shows a turn over: its time, and Claude's own measure when written. */
export type ClaudeTranscriptTurnEnd = { at?: number; durationMs?: number }

/** An assistant row Claude wrote to report an auth or API failure rather than a completed reply. */
export function isClaudeTranscriptErrorRow(row: Record<string, unknown>): boolean {
  return (
    row.isApiErrorMessage === true ||
    row.is_api_error_message === true ||
    (row.error !== undefined && row.error !== null && row.error !== false && row.error !== '') ||
    (row.api_error !== undefined &&
      row.api_error !== null &&
      row.api_error !== false &&
      row.api_error !== '') ||
    (row.apiErrorStatus !== undefined && row.apiErrorStatus !== null) ||
    (row.api_error_status !== undefined && row.api_error_status !== null)
  )
}

/** A final reply's text, which ends a turn where Claude wrote no turn-duration row (most of its
 *  transcripts); a thinking line with the same stop reason can still be followed by more, and an
 *  auth/API error or synthetic repair frame never finishes a turn as a success. */
export function isClaudeTranscriptFinalReply(row: Record<string, unknown>): boolean {
  if (row.type !== 'assistant' || isClaudeTranscriptErrorRow(row)) {
    return false
  }
  const stripped = claudeMessageWithoutSyntheticText(row)
  if (!stripped) {
    return false
  }
  const message = claudeRecord(stripped.message)
  const content = Array.isArray(message?.content) ? message.content : []
  return (
    ['end_turn', 'stop_sequence'].includes(String(message?.stop_reason)) &&
    content.some((part) => claudeRecord(part)?.type === 'text') &&
    !content.some((part) => claudeRecord(part)?.type === 'tool_use')
  )
}

/** Tracks whether rows in the running turn ended it cleanly without an auth or API failure. */
export function createClaudeRunningTurnTracker(initiallyInTurn: boolean) {
  let inTurn = initiallyInTurn
  let failed = false
  let end: ClaudeTranscriptTurnEnd | null = null
  return {
    setInTurn: (active: boolean) => {
      inTurn = active
      failed = false
      if (active) {
        end = null
      }
    },
    onTurnDuration: (row: Record<string, unknown>, at: number | undefined) => {
      if (inTurn && !failed) {
        const { durationMs } = row
        end = {
          ...(at === undefined ? {} : { at }),
          ...(typeof durationMs === 'number' && durationMs >= 0 ? { durationMs } : {})
        }
      }
    },
    onRow: (row: Record<string, unknown>, at: number | undefined, canEnd: boolean) => {
      if (!inTurn) {
        return
      }
      if (canEnd && isClaudeTranscriptErrorRow(row)) {
        failed = true
        end = null
        return
      }
      const ended = canEnd && isClaudeTranscriptFinalReply(row)
      if (ended) {
        failed = false
      }
      end = ended ? (at === undefined ? {} : { at }) : null
    },
    end: () => end
  }
}
