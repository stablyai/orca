import type { NativeChatTextBlock } from '../../../shared/native-chat/native-chat-types'
import { NATIVE_CHAT_NARRATION_PRESENTATION } from '../../../shared/native-chat/transcript/row-content/native-chat-narration'

const NARRATION = Buffer.from('narration')

export function claudeNarrationBlock(text: string): NativeChatTextBlock {
  return { type: 'text', text, presentation: NATIVE_CHAT_NARRATION_PRESENTATION }
}

export function isClaudeNarration(part: Record<string, unknown> | null): boolean {
  const signature = part?.signature
  if (part?.type !== 'thinking' || typeof signature !== 'string') {
    return false
  }
  const bytes = Buffer.from(signature, 'base64')
  let offset = 0
  const readVarint = (end: number): number => {
    let value = 0
    for (let shift = 0; shift <= 28 && offset < end; shift += 7) {
      const byte = bytes[offset++]!
      value += (byte & 0x7f) * 2 ** shift
      if (byte < 0x80) {
        return value
      }
    }
    return Number.NaN
  }

  // Claude does not document this envelope. Read only the cleartext subtype in the
  // observed metadata field, not arbitrary matches in the opaque signature payload.
  if (bytes[offset++] !== 0x08 || readVarint(bytes.length) !== 4 || bytes[offset++] !== 0x12) {
    return false
  }
  const payloadSize = readVarint(bytes.length)
  const payloadEnd = offset + payloadSize
  if (!(payloadEnd <= bytes.length && offset < payloadEnd) || bytes[offset++] !== 0x0a) {
    return false
  }
  const metadataSize = readVarint(payloadEnd)
  const metadataEnd = offset + metadataSize
  if (!(metadataEnd <= payloadEnd)) {
    return false
  }
  while (offset < metadataEnd) {
    const tag = readVarint(metadataEnd)
    if (tag % 8 === 0) {
      if (!Number.isFinite(readVarint(metadataEnd))) {
        return false
      }
    } else if (tag % 8 === 2) {
      const size = readVarint(metadataEnd)
      const end = offset + size
      if (!(end <= metadataEnd)) {
        return false
      }
      if (tag === 0x42) {
        return bytes.subarray(offset, end).equals(NARRATION)
      }
      offset = end
    } else {
      return false
    }
  }
  return false
}
