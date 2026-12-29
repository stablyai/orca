import { parseNativeChatCommandEnvelope } from '../../../shared/native-chat/transcript/messages/native-chat-command-envelope'
import { isClaudeToolResultContent } from '../../../shared/agent-hook-listener/providers/claude/transcripts/claude-tool-content'
import { isLocalCommandOutputText } from '../../../shared/native-chat/tools/native-chat-command-output'
import { isImageSourceRecord } from '../../native-chat/transcript-decoding/transcript-record-blocks'
import { decodeClaudeTranscriptLine } from '../../native-chat/transcript-decoding/transcript-line-decoders-claude'
import { claudeEnvelopeStopHookFeedbackRow } from '../structured/journal/claude-stop-hook-feedback'
import {
  isClaudePeerMessageTurnStart,
  isClaudeTaskNotificationTurnStart
} from '../structured/journal/claude-internal-message-content'
import {
  claudeOutputEnvelope,
  claudeRecord,
  type ClaudeMessageEnvelope
} from '../structured/journal/claude-structured-item-translation'

/** What a local command printed (/compact's "Compacted", its hook output), as Claude saves it under
 *  the command's row: output, not a prompt; the command's own row says where the command came from. */
function isCommandOutput(row: Record<string, unknown>): boolean {
  const content = claudeRecord(row.message)?.content
  return (
    row.type === 'user' &&
    typeof row.parentUuid === 'string' &&
    typeof content === 'string' &&
    isLocalCommandOutputText(content)
  )
}

export function isCompletedClaudeLocalCommand(
  command: Record<string, unknown>,
  output: Record<string, unknown> | undefined
): boolean {
  if (
    command.type !== 'user' ||
    !output ||
    output.parentUuid !== command.uuid ||
    !isCommandOutput(output)
  ) {
    return false
  }
  const content = claudeRecord(command.message)?.content
  return typeof content === 'string' && parseNativeChatCommandEnvelope(content) !== null
}

export function claudeTranscriptPrompt(
  row: Record<string, unknown>,
  envelope: ClaudeMessageEnvelope | null,
  providerSessionId: string
) {
  const feedback = envelope && claudeEnvelopeStopHookFeedbackRow(envelope)
  const candidate =
    row.type === 'attachment' ||
    (envelope?.role === 'user' &&
      !feedback &&
      envelope.content.some((part) => !isClaudeToolResultContent(part)))
  const decodedPrompt = candidate
    ? decodeClaudeTranscriptLine(JSON.stringify(row), `${providerSessionId}:${String(row.uuid)}`)
    : null
  const prompt =
    candidate &&
    (!envelope?.isInjectedUserTurn ||
      decodedPrompt?.blocks.some((block) => block.type !== 'tool-result'))
  const decoded = prompt ? decodedPrompt : null
  // Inline image data has no path to show, but the prompt still opens a turn.
  const imageOnlyPrompt =
    candidate &&
    !decodedPrompt &&
    envelope?.isInjectedUserTurn === false &&
    envelope.content.some((part) => claudeRecord(part)?.type === 'image')
  // A stop marker restates the chat's own interrupted turn, which its turn row already reads.
  return {
    decoded,
    imageOnlyPrompt,
    // Queued input and injected image paths stay visible inside the current turn.
    continuesTurn:
      row.type === 'attachment' ||
      (envelope?.isInjectedUserTurn === true &&
        decoded !== null &&
        isImageSourceRecord(decoded.blocks)),
    ignored:
      prompt && !imageOnlyPrompt && (!decoded || decoded.role === 'system' || isCommandOutput(row)),
    internalTurnStart:
      candidate && (isClaudeTaskNotificationTurnStart(row) || isClaudePeerMessageTurnStart(row)),
    hasWork: Boolean(envelope && (claudeOutputEnvelope(envelope).content.length || feedback))
  }
}
