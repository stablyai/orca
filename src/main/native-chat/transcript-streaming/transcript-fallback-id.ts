import type { NativeChatMessage } from '../../../shared/native-chat/native-chat-types'
import {
  nativeChatDecodedMessages,
  type NativeChatLineDecoder
} from '../transcript-decoding/transcript-decoded-line'

const TRANSCRIPT_POSITION_WIDTH = 16

/** Stable JSONL position id shared by full reads and incremental tailing. */
export function transcriptFallbackId(filePath: string, byteOffset: number): string {
  return `${filePath}:${positionPart(byteOffset)}`
}

function positionPart(value: number): string {
  return value.toString().padStart(TRANSCRIPT_POSITION_WIDTH, '0')
}

/** Why: held decoder messages surface on later lines; their ids still carry the source line offset. */
export function transcriptOffsetFromMessageId(messageId: string): number | undefined {
  const match = /:(\d{16})(?::[^:]*)?$/.exec(messageId)
  if (!match) {
    return undefined
  }
  const offset = Number(match[1])
  return Number.isSafeInteger(offset) ? offset : undefined
}

export function transcriptMessageEntry(
  message: NativeChatMessage,
  fallbackOffset: number
): { message: NativeChatMessage; offset: number } {
  return { message, offset: transcriptOffsetFromMessageId(message.id) ?? fallbackOffset }
}

/** Drain messages a reverse decoder held pending a later record; empty-line reads flush them. */
export function drainHeldTranscriptMessages(
  decode: NativeChatLineDecoder,
  filePath: string,
  fallbackOffset: number
): { message: NativeChatMessage; offset: number }[] {
  const drained: { message: NativeChatMessage; offset: number }[] = []
  for (;;) {
    const messages = nativeChatDecodedMessages(
      decode('', transcriptFallbackId(filePath, fallbackOffset))
    )
    if (messages.length === 0) {
      return drained
    }
    for (const message of messages.toReversed()) {
      drained.push(transcriptMessageEntry(message, fallbackOffset))
    }
  }
}
