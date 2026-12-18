import { createHash } from 'node:crypto'
import { assertJsonTextStructureWithinLimits } from '../json-stream/json-text-structure-limit'
import {
  BLIND_REVIEW_BYTES,
  BlindReviewPacket,
  type NativeReview
} from '../rpc-contract/agent-blind-review-params'

export function reviewSnapshot(input: string) {
  if (Buffer.byteLength(input) > BLIND_REVIEW_BYTES) {
    throw new Error('Review packet too large.')
  }
  assertJsonTextStructureWithinLimits(input, { nestingDepth: 4, structuralTokens: 2048 })
  return serializeReview(BlindReviewPacket.parse(JSON.parse(input)))
}

export function serializeReview(packet: NativeReview['packet']) {
  // A provider can expand @file mentions even in print mode with tools disabled.
  // Encode after parsing so escaped mentions and literal ones get the same digest.
  const content = JSON.stringify(packet).replaceAll('@', '\\u0040')
  if (Buffer.byteLength(content) > BLIND_REVIEW_BYTES) {
    throw new Error('Encoded review packet too large.')
  }
  return { packet, content, inputSha256: createHash('sha256').update(content).digest('hex') }
}
