import { isClaudeToolResultContent } from '../../../shared/agent-hook-listener/providers/claude/transcripts/claude-tool-content'
import { imageSourcePathFromText } from '../../../shared/native-chat/transcript/images/native-chat-image-transcript-markers'
import { isLocalCommandOutputText } from '../../../shared/native-chat/tools/native-chat-command-output'
import { extractString } from '../../../shared/text/trimmed-string'
import { asRecord } from '../../ai-vault/parsing/session-record-fields'
import { claudeContentBlocks } from '../../native-chat/transcript-decoding/transcript-record-blocks'
import { claudeInterruptedMessageId } from '../../native-chat/transcript-decoding/transcript-turn-markers'
import { claudeStopHookFeedbackRow } from '../structured/journal/claude-stop-hook-feedback'

/** A saved root row Claude hides, given to it by something other than a person. */
function isClaudeDeliveredMessage(row: Record<string, unknown>): boolean {
  if (row.type !== 'user' || row.isSidechain === true || row.parent_tool_use_id != null) {
    return false
  }
  // Only a row Claude marks hidden: one it shows, such as a voice call, must stay visible.
  if (row.isMeta !== true && row.isSynthetic !== true) {
    return false
  }
  // 'unclassified' and 'unknown' are Claude not knowing, so the row reads as it would without them.
  const originKind = extractString(asRecord(row.origin)?.kind)
  if (originKind !== null) {
    return originKind !== 'human' && originKind !== 'unclassified'
  }
  const turnOrigin = extractString(row.turnOrigin)
  return turnOrigin !== null && !['human', 'sdk', 'unknown'].includes(turnOrigin)
}

/** A delivery that opens its own turn. Pass the row as saved: a queued prompt decodes into a user row. */
export function isClaudeDeliveredTurnStart(row: Record<string, unknown>): boolean {
  if (
    !isClaudeDeliveredMessage(row) ||
    row.isCompactSummary === true ||
    claudeInterruptedMessageId(row) !== undefined
  ) {
    return false
  }
  const content = asRecord(row.message)?.content
  if (Array.isArray(content) && content.some(isClaudeToolResultContent)) {
    return false
  }
  const texts = claudeContentBlocks(content).map((block) =>
    block.type === 'text' ? block.text : null
  )
  const only = texts.length === 1 ? texts[0] : null
  if (only && (claudeStopHookFeedbackRow(only) || isLocalCommandOutputText(only))) {
    return false
  }
  const isImageCompanion =
    texts.length > 0 && texts.every((text) => text !== null && imageSourcePathFromText(text))
  return !isImageCompanion
}
