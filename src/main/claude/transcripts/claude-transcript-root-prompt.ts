import { isImageSourceRecord } from '../../native-chat/transcript-decoding/transcript-record-blocks'
import { claudeTranscriptPrompt } from './claude-transcript-prompt'
import { readClaudeMessageEnvelope } from '../structured/journal/claude-structured-item-translation'

/** Attachments/queued steer and tool results continue the existing root. */
export function isClaudeTranscriptRootPrompt(row: Record<string, unknown>): boolean {
  if (row.type !== 'user' || row.isSidechain === true || row.parent_tool_use_id != null) {
    return false
  }
  const envelope = readClaudeMessageEnvelope({
    ...row,
    session_id: row.sessionId,
    parent_tool_use_id: null
  })
  const { decoded, ignored, internalTurnStart } = claudeTranscriptPrompt(
    row,
    envelope,
    String(row.sessionId)
  )
  // The decoder keeps image paths for rendering, but they belong to the preceding prompt.
  const imageCompanion =
    envelope?.isInjectedUserTurn && decoded && isImageSourceRecord(decoded.blocks)
  return !ignored && (internalTurnStart || (decoded?.role === 'user' && !imageCompanion))
}
