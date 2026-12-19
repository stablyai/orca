import { createHash } from 'node:crypto'
import type { NativeChatMessage } from '../../../shared/native-chat/native-chat-types'
import {
  nativeChatLineDecoderForAgent,
  type NativeChatLineDecoder
} from '../transcript-decoding/transcript-line-decoder-for-agent'

/** Codex only: opaque file identity, since a continuation can move a session to another file. */
export function transcriptSourceToken(
  filePath: string,
  decode: NativeChatLineDecoder
): string | undefined {
  if (decode !== nativeChatLineDecoderForAgent('codex')) {
    return undefined
  }
  // Offsets count decompressed bytes, so a rollout and its compressed twin share cursors.
  return createHash('sha256')
    .update(filePath.replace(/\.zstd?$/i, ''))
    .digest('base64url')
}

/** Modern readers use record position; legacy readers retain their historical backward-clock clamp. */
export function inTranscriptFileOrder(
  message: NativeChatMessage,
  latest: number,
  sourceOffset?: number,
  transcriptSource?: string
): { message: NativeChatMessage; latest: number } {
  if (sourceOffset !== undefined) {
    return {
      message: {
        ...message,
        transcriptOrder: sourceOffset,
        ...(transcriptSource !== undefined ? { transcriptSource } : {})
      },
      latest
    }
  }
  if (message.timestamp === null || message.timestamp >= latest) {
    return { message, latest: Math.max(latest, message.timestamp ?? latest) }
  }
  // Equal timestamps sort by ID, so advance at least one millisecond.
  const timestamp = latest + 1
  return { message: { ...message, timestamp }, latest: timestamp }
}
