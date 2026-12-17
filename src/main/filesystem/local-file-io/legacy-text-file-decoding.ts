import { isUtf8 } from 'node:buffer'
import { setImmediate } from 'node:timers/promises'
import {
  beginsWithUtf8Bom,
  decodeTextWithEncoding,
  utf16BomEncoding
} from '../../../shared/text/legacy-text-decoding'

const ENCODING_SAMPLE_BYTES = 8 * 1024
// Keep the same confidence floor as Git diff decoding so weak guesses stay untouched.
const MINIMUM_GUESS_CONFIDENCE = 50
const yieldToEventLoop = () => setImmediate()

export type DecodedTextFileContent = {
  content: string
  /** True when content was decoded from non-UTF-8 bytes; saves still need conversion consent. */
  decodedLegacy?: true
}

/** Decodes UTF-8 unchanged, and detects common legacy encodings such as GB2312/GBK/GB18030. */
export async function decodeTextFileForViewer(bytes: Buffer): Promise<DecodedTextFileContent> {
  if (isUtf8(bytes)) {
    return { content: bytes.toString('utf-8') }
  }
  const decoded = await decodeLegacyText(bytes)
  if (decoded === undefined) {
    return { content: bytes.toString('utf-8') }
  }
  return { content: decoded, decodedLegacy: true }
}

async function decodeLegacyText(bytes: Buffer): Promise<string | undefined> {
  if (bytes.length === 0 || beginsWithUtf8Bom(bytes) || utf16BomEncoding(bytes)) {
    return undefined
  }
  const { analyse } = await import('chardet')
  const candidates = analyse(encodingSample(bytes))
  const match = candidates[0]
  if (match && match.confidence >= MINIMUM_GUESS_CONFIDENCE) {
    const detected = match.name.toLowerCase().replace(/[^a-z0-9]/g, '')
    // Valid UTF-8 returned above; chardet can mistake a short multibyte file for UTF-32.
    if (detected && detected !== 'ascii' && !detected.startsWith('utf')) {
      const text = await decodeTextWithEncoding(bytes, detected, yieldToEventLoop)
      if (text !== undefined) {
        return text
      }
    }
  }
  // Short GBK/GB2312/GB18030 text often scores below the confidence floor.
  let hasGbCandidate = false
  let hasOtherCandidate = false
  for (const candidate of candidates) {
    if (candidate.confidence <= 0) {
      continue
    }
    const name = candidate.name.toLowerCase().replace(/[^a-z0-9]/g, '')
    if (name === 'gbk' || name === 'gb2312' || name === 'gb18030') {
      hasGbCandidate = true
    } else if (name !== 'ascii' && !name.startsWith('utf')) {
      hasOtherCandidate = true
    }
  }
  return !hasOtherCandidate || hasGbCandidate
    ? decodeTextWithEncoding(bytes, 'gb18030', yieldToEventLoop)
    : undefined
}

function encodingSample(bytes: Buffer): Uint8Array {
  if (bytes.length <= ENCODING_SAMPLE_BYTES) {
    return bytes
  }
  for (let index = 0; index < ENCODING_SAMPLE_BYTES; index++) {
    if (bytes[index]! >= 0x80) {
      return bytes.subarray(0, ENCODING_SAMPLE_BYTES)
    }
  }
  let laterHigh = -1
  for (let index = ENCODING_SAMPLE_BYTES; index < bytes.length; index++) {
    if (bytes[index]! >= 0x80) {
      laterHigh = index
      break
    }
  }
  if (laterHigh === -1) {
    return bytes.subarray(0, ENCODING_SAMPLE_BYTES)
  }
  const start = Math.max(0, laterHigh - ENCODING_SAMPLE_BYTES / 2)
  return bytes.subarray(start, Math.min(bytes.length, start + ENCODING_SAMPLE_BYTES))
}
