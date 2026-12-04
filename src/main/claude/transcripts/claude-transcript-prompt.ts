import { isClaudeToolResultContent } from '../../../shared/agent-hook-listener/providers/claude/transcripts/claude-tool-content'
import { isLocalCommandOutputText } from '../../../shared/native-chat/tools/native-chat-command-output'
import { isTextBlock, type NativeChatMessage } from '../../../shared/native-chat/native-chat-types'
import { decodeClaudeTranscriptLine } from '../../native-chat/transcript-decoding/transcript-line-decoders-claude'
import { claudeEnvelopeStopHookFeedbackRow } from '../structured/journal/claude-stop-hook-feedback'
import { isClaudeTaskNotificationTurnStart } from '../structured/journal/claude-internal-message-content'
import {
  claudeOutputEnvelope,
  type ClaudeMessageEnvelope
} from '../structured/journal/claude-structured-item-translation'

/** What a local command printed (/compact's "Compacted", its hook output): output, not a prompt;
 *  the command's own row says whether the command came from this chat. */
function isCommandOutput(message: NativeChatMessage): boolean {
  return (
    message.role === 'user' &&
    message.blocks.every(isTextBlock) &&
    isLocalCommandOutputText(message.blocks.map((block) => block.text).join('\n'))
  )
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
  // A stop marker restates the chat's own interrupted turn, which its turn row already reads.
  return {
    decoded,
    ignored: prompt && (!decoded || decoded.role === 'system' || isCommandOutput(decoded)),
    internalTurnStart: candidate && isClaudeTaskNotificationTurnStart(row),
    hasWork: Boolean(envelope && (claudeOutputEnvelope(envelope).content.length || feedback))
  }
}
