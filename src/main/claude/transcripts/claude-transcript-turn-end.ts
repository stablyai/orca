import { claudeRecord } from '../structured/journal/claude-structured-item-translation'
import {
  claudeMessageWithoutSyntheticText,
  isClaudeTranscriptErrorRow
} from '../../../shared/agent-hook-listener/providers/claude/transcripts/claude-synthetic-message'

export { isClaudeTranscriptErrorRow }

/** Where Claude's transcript shows a turn over: its time, and Claude's own measure when written. */
export type ClaudeTranscriptTurnEnd = { at?: number; durationMs?: number }

/** A final reply's text, which ends a turn where Claude wrote no turn-duration row (most of its
 *  transcripts); a thinking line with the same stop reason can still be followed by more, and an
 *  auth/API error or synthetic repair frame never finishes a turn as a success. */
export function isClaudeTranscriptFinalReply(
  row: Record<string, unknown>,
  allowMissingStop = false
): boolean {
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
    ((allowMissingStop && message?.stop_reason == null) ||
      ['end_turn', 'stop_sequence'].includes(String(message?.stop_reason))) &&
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
