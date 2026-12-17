import { isUtf8 } from 'node:buffer'
import { setImmediate } from 'node:timers/promises'
import type { GitDiffEncodingOptions } from '../../../../shared/git/diff/git-diff-encoding'
import {
  beginsWithUtf8Bom,
  beginsWithUtf32LeBom,
  decodeTextWithEncoding,
  utf16BomEncoding
} from '../../../../shared/text/legacy-text-decoding'

// Combined diffs guess several sides on the same runtime thread.
const ENCODING_SAMPLE_BYTES = 8 * 1024
// ICU/chardet scores 0-100: multi-byte matches hit 100, short SBCS sentences score ~55+, and weak guesses <= 25.
const MINIMUM_GUESS_CONFIDENCE = 50

const yieldToEventLoop = () => setImmediate()

export async function decodeGitDiffUtf16Text(
  bytes: Buffer,
  fileEncoding: GitDiffEncodingOptions['fileEncoding'],
  mayContainUtf16: boolean
): Promise<string | undefined> {
  const bom = utf16BomEncoding(bytes)
  const explicit =
    fileEncoding === 'utf16le' || fileEncoding === 'utf16be' ? fileEncoding : undefined
  const encoding =
    bom ??
    (explicit &&
    mayContainUtf16 &&
    !beginsWithUtf8Bom(bytes) &&
    !beginsWithUtf32LeBom(bytes) &&
    !isUtf8(bytes)
      ? explicit
      : undefined)
  if (!encoding || bytes.length % 2 !== 0) {
    return undefined
  }
  const text = await decodeTextWithEncoding(bytes, encoding, yieldToEventLoop)
  // oxlint-disable-next-line eslint/no-control-regex -- Keep forced decoding from turning binary controls into editable text.
  return text !== undefined && (bom || !/[\x01-\x08\x0b\x0e-\x1f]/u.test(text)) ? text : undefined
}

export async function decodeLegacyGitDiffText(
  bytes: Buffer,
  { fileEncoding, guessFileEncoding = true }: GitDiffEncodingOptions
): Promise<string | undefined> {
  if (beginsWithUtf8Bom(bytes) || utf16BomEncoding(bytes) || isUtf8(bytes)) {
    return undefined
  }
  if (fileEncoding && fileEncoding !== 'utf8') {
    const explicit =
      fileEncoding === 'utf16le' || fileEncoding === 'utf16be'
        ? await decodeGitDiffUtf16Text(bytes, fileEncoding, true)
        : await decodeTextWithEncoding(bytes, fileEncoding, yieldToEventLoop)
    if (explicit !== undefined) {
      return explicit
    }
  }
  if (!guessFileEncoding) {
    return undefined
  }

  const { analyse } = await import('chardet')
  const match = analyse(bytes.subarray(0, ENCODING_SAMPLE_BYTES))[0]
  if (!match || match.confidence < MINIMUM_GUESS_CONFIDENCE) {
    return undefined
  }
  const detected = match.name.toLowerCase().replace(/[^a-z0-9]/g, '')
  if (!detected || detected === 'ascii' || detected.startsWith('utf')) {
    return undefined
  }

  return decodeTextWithEncoding(bytes, detected, yieldToEventLoop)
}
