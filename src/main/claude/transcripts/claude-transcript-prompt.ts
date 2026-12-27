import { parseNativeChatCommandEnvelope } from '../../../shared/native-chat/transcript/messages/native-chat-command-envelope'
import { isClaudeToolResultContent } from '../../../shared/agent-hook-listener/providers/claude/transcripts/claude-tool-content'
import { isLocalCommandOutputText } from '../../../shared/native-chat/tools/native-chat-command-output'
import { decodeClaudeTranscriptLine } from '../../native-chat/transcript-decoding/transcript-line-decoders-claude'
import { claudeEnvelopeStopHookFeedbackRow } from '../structured/journal/claude-stop-hook-feedback'
import {
  isClaudeProviderTurnStart,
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
  providerSessionId: string,
  matchesOrcaSend?: boolean
) {
  const feedback = envelope && claudeEnvelopeStopHookFeedbackRow(envelope)
  const hasToolResult = envelope?.content.some(isClaudeToolResultContent) ?? false
  const commandOutput = isCommandOutput(row)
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
  const ignored = prompt && (!decoded || decoded.role === 'system' || commandOutput)
  const internalTurnStart =
    matchesOrcaSend === undefined
      ? candidate && isClaudeTaskNotificationTurnStart(row)
      : envelope?.role === 'user' &&
        !feedback &&
        !hasToolResult &&
        !commandOutput &&
        !ignored &&
        isClaudeProviderTurnStart(row, matchesOrcaSend)
  // A stop marker restates the chat's own interrupted turn, which its turn row already reads.
  return {
    decoded: internalTurnStart ? null : decoded,
    ignored: internalTurnStart ? false : ignored,
    internalTurnStart,
    hasWork: Boolean(envelope && (claudeOutputEnvelope(envelope).content.length || feedback))
  }
}
