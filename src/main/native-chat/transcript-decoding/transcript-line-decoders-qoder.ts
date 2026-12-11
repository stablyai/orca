import {
  NATIVE_CHAT_INTERRUPTED_STATUS_TEXT,
  type NativeChatMessage
} from '../../../shared/native-chat/native-chat-types'
import { parseJsonObject } from '../../ai-vault/parsing/session-json-object'
import { decodeClaudeTranscriptLine } from './transcript-line-decoders-claude'
import { qoderInterruptRowId } from './transcript-turn-markers'

/** Claude's format, except Qoder's bare interrupt notice (no `interruptedMessageId`) is the interrupted status row. */
export function decodeQoderTranscriptLine(
  line: string,
  fallbackId: string
): NativeChatMessage | null {
  const message = decodeClaudeTranscriptLine(line, fallbackId)
  const record = message ? parseJsonObject(line) : null
  if (!message || !record || !qoderInterruptRowId(record)) {
    return message
  }
  return {
    ...message,
    role: 'system',
    blocks: [{ type: 'text', text: NATIVE_CHAT_INTERRUPTED_STATUS_TEXT }]
  }
}
