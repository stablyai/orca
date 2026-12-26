import { BRIDGE_ID_PATTERN, BRIDGE_PROTOCOL_VERSION } from './bridge-frame-fields'
import type { BridgeHostMessage } from './bridge-envelope'
import { isPlainRecord } from '../../../../../src/shared/validation/plain-record'

type BridgeBinaryMetadata = Extract<BridgeHostMessage, { binary: unknown }>['binary']['metadata']

const METADATA_NUMERIC_KEYS = [
  'offsetTop',
  'pageScaleFactor',
  'deviceWidth',
  'deviceHeight',
  'imageWidth',
  'imageHeight',
  'scrollOffsetX',
  'scrollOffsetY',
  'timestamp'
] as const

function isBridgeBinaryMetadata(value: unknown): value is BridgeBinaryMetadata {
  if (!isPlainRecord(value)) {
    return false
  }
  for (let index = 0; index < METADATA_NUMERIC_KEYS.length; index += 1) {
    const field = value[METADATA_NUMERIC_KEYS[index]!]
    if (field !== undefined && (typeof field !== 'number' || !Number.isFinite(field))) {
      return false
    }
  }
  return true
}

/** Fast-path validator for hot 30fps binary screencast events, bypassing Zod union backtracking. */
export function tryReadBinaryEventMessage(value: unknown): BridgeHostMessage | null | undefined {
  if (!isPlainRecord(value)) {
    return undefined
  }
  if (value.type !== 'event' || !('binary' in value)) {
    return undefined
  }
  const { id, seq, binary } = value
  if (
    value.v !== BRIDGE_PROTOCOL_VERSION ||
    typeof id !== 'string' ||
    !BRIDGE_ID_PATTERN.test(id) ||
    typeof seq !== 'number' ||
    !Number.isInteger(seq) ||
    seq < 0 ||
    !isPlainRecord(binary)
  ) {
    return null
  }
  const { b64, format, frameSeq, metadata } = binary
  if (
    typeof b64 !== 'string' ||
    (format !== 'jpeg' && format !== 'png') ||
    typeof frameSeq !== 'number' ||
    !Number.isInteger(frameSeq) ||
    frameSeq < 0 ||
    !isBridgeBinaryMetadata(metadata)
  ) {
    return null
  }
  return {
    v: BRIDGE_PROTOCOL_VERSION,
    type: 'event',
    id,
    seq,
    binary: {
      b64,
      format,
      frameSeq,
      metadata
    }
  }
}
