import { claudeRecord } from '../structured/journal/claude-structured-item-translation'
import { isClaudeTranscriptRootPrompt } from './claude-transcript-root-prompt'

export type ClaudeTranscriptTurnEnd = { at?: number; durationMs?: number }

/** Whether Claude's transcript, read in order after a saved point, ends with its root turn over. */
export function createClaudeTranscriptTurnEnd() {
  let end: ClaudeTranscriptTurnEnd | null = null
  return {
    observe: (row: Record<string, unknown>): void => {
      if (row.isSidechain === true) {
        return
      }
      const at = typeof row.timestamp === 'string' ? Date.parse(row.timestamp) : Number.NaN
      const stamp = Number.isFinite(at) && at > 0 ? { at } : {}
      if (row.type === 'system' && row.subtype === 'turn_duration') {
        const durationMs = typeof row.durationMs === 'number' ? row.durationMs : undefined
        end = { ...stamp, ...(durationMs !== undefined && durationMs >= 0 ? { durationMs } : {}) }
        return
      }
      if (row.type !== 'user' && row.type !== 'assistant' && row.type !== 'attachment') {
        return
      }
      // Anything Claude does after an end (a tool result, a queued steer, a new prompt) reopens it.
      end = isClaudeTranscriptRootPrompt(row) || !endsTurn(row) ? null : stamp
    },
    ended: (): ClaudeTranscriptTurnEnd | null => end
  }
}

/** A final reply's text; a thinking line with the same stop reason can still be followed by more. */
function endsTurn(row: Record<string, unknown>): boolean {
  const message = claudeRecord(row.message)
  const content = Array.isArray(message?.content) ? message.content : []
  return (
    row.type === 'assistant' &&
    ['end_turn', 'stop_sequence'].includes(String(message?.stop_reason)) &&
    content.some((part) => claudeRecord(part)?.type === 'text') &&
    !content.some((part) => claudeRecord(part)?.type === 'tool_use')
  )
}
