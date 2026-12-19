import type { NativeChatMessage } from '../../../shared/native-chat/native-chat-types'
import type { NativeChatLineDecoder } from '../transcript-decoding/transcript-line-decoder-for-agent'

export type TranscriptPageRecord = {
  message: NativeChatMessage
  reasoning?: NativeChatMessage
  offset: number
}

export function decodeTranscriptRecord(decode: NativeChatLineDecoder, line: string, id: string) {
  let reasoning: NativeChatMessage | undefined
  const message = decode(line, id, (row) => {
    reasoning = row
  })
  return { message, reasoning }
}

export function transcriptRecordRows(message: NativeChatMessage, reasoning?: NativeChatMessage) {
  if (!reasoning) {
    return [message]
  }
  // Both rows occupy the same physical record, including a backward-clock correction.
  const { timestamp, transcriptOrder } = message
  return [
    { ...reasoning, timestamp, ...(transcriptOrder === undefined ? {} : { transcriptOrder }) },
    message
  ]
}

export function transcriptPageRows(
  records: readonly TranscriptPageRecord[],
  includeOffsets: boolean
) {
  return {
    messages: records.flatMap(({ message, reasoning }) => transcriptRecordRows(message, reasoning)),
    ...(includeOffsets
      ? {
          messageOffsets: records.flatMap(({ offset, reasoning }) =>
            reasoning ? [offset, offset] : [offset]
          )
        }
      : {})
  }
}

/** Modern readers use record position; legacy readers retain their historical backward-clock clamp. */
export function inTranscriptFileOrder(
  message: NativeChatMessage,
  latest: number,
  sourceOffset?: number
): { message: NativeChatMessage; latest: number } {
  if (sourceOffset !== undefined) {
    return { message: { ...message, transcriptOrder: sourceOffset }, latest }
  }
  if (message.timestamp === null || message.timestamp >= latest) {
    return { message, latest: Math.max(latest, message.timestamp ?? latest) }
  }
  // Equal timestamps sort by ID, so advance at least one millisecond.
  const timestamp = latest + 1
  return { message: { ...message, timestamp }, latest: timestamp }
}
