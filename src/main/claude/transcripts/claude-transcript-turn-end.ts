import { claudeRecord } from '../structured/journal/claude-structured-item-translation'

/** Where Claude's transcript shows a turn over: its time, and Claude's own measure when written. */
export type ClaudeTranscriptTurnEnd = { at?: number; durationMs?: number }

/** A final reply's text, which ends a turn where Claude wrote no turn-duration row (most of its
 *  transcripts); a thinking line with the same stop reason can still be followed by more. */
export function isClaudeTranscriptFinalReply(row: Record<string, unknown>): boolean {
  const message = claudeRecord(row.message)
  const content = Array.isArray(message?.content) ? message.content : []
  return (
    row.type === 'assistant' &&
    ['end_turn', 'stop_sequence'].includes(String(message?.stop_reason)) &&
    content.some((part) => claudeRecord(part)?.type === 'text') &&
    !content.some((part) => claudeRecord(part)?.type === 'tool_use')
  )
}
