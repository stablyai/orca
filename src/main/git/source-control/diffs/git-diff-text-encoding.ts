import { isUtf8 } from 'node:buffer'
import { setImmediate } from 'node:timers/promises'
import type { GitDiffEncodingOptions } from '../../../../shared/git/diff/git-diff-encoding'

// Combined diffs guess several sides on the same runtime thread.
const ENCODING_SAMPLE_BYTES = 8 * 1024
const MINIMUM_GUESS_CONFIDENCE = 0.8
const DECODE_CHUNK_BYTES = 256 * 1024
const UTF8_BOM = Buffer.from([0xef, 0xbb, 0xbf])
const UTF16_LE_BOM = Buffer.from([0xff, 0xfe])
const UTF16_BE_BOM = Buffer.from([0xfe, 0xff])
const UTF32_LE_BOM = Buffer.from([0xff, 0xfe, 0, 0])

const detectorLabels: Readonly<Partial<Record<string, string>>> = {
  gb2312: 'gb18030',
  big5: 'cp950',
  ibm866: 'cp866'
}

function beginsWith(bytes: Buffer, prefix: Buffer): boolean {
  return bytes.subarray(0, prefix.length).equals(prefix)
}

function utf16BomEncoding(bytes: Buffer): 'utf16le' | 'utf16be' | undefined {
  if (beginsWith(bytes, UTF16_LE_BOM) && !beginsWith(bytes, UTF32_LE_BOM)) {
    return 'utf16le'
  }
  if (beginsWith(bytes, UTF16_BE_BOM)) {
    return 'utf16be'
  }
  return undefined
}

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
    !beginsWith(bytes, UTF8_BOM) &&
    !beginsWith(bytes, UTF32_LE_BOM) &&
    !isUtf8(bytes)
      ? explicit
      : undefined)
  if (!encoding || bytes.length % 2 !== 0) {
    return undefined
  }
  const text = await decodeWithEncoding(bytes, encoding)
  // oxlint-disable-next-line eslint/no-control-regex -- Keep forced decoding from turning binary controls into editable text.
  return text !== undefined && (bom || !/[\x01-\x08\x0b\x0e-\x1f]/u.test(text)) ? text : undefined
}

export async function decodeLegacyGitDiffText(
  bytes: Buffer,
  { fileEncoding, guessFileEncoding = true }: GitDiffEncodingOptions
): Promise<string | undefined> {
  if (beginsWith(bytes, UTF8_BOM) || utf16BomEncoding(bytes) || isUtf8(bytes)) {
    return undefined
  }
  if (fileEncoding && fileEncoding !== 'utf8') {
    const explicit =
      fileEncoding === 'utf16le' || fileEncoding === 'utf16be'
        ? await decodeGitDiffUtf16Text(bytes, fileEncoding, true)
        : await decodeWithEncoding(bytes, fileEncoding)
    if (explicit !== undefined) {
      return explicit
    }
  }
  if (!guessFileEncoding) {
    return undefined
  }

  const { detect } = await import('jschardet')
  const { encoding, confidence } = detect(bytes.subarray(0, ENCODING_SAMPLE_BYTES))
  if (confidence < MINIMUM_GUESS_CONFIDENCE) {
    return undefined
  }
  const detected = encoding?.toLowerCase().replace(/[^a-z0-9]/g, '')
  if (!detected || detected === 'ascii' || detected.startsWith('utf')) {
    return undefined
  }

  return decodeWithEncoding(bytes, detectorLabels[detected] ?? detected)
}

async function decodeWithEncoding(bytes: Buffer, encoding: string): Promise<string | undefined> {
  const { default: iconv } = await import('iconv-lite')
  if (!iconv.encodingExists(encoding)) {
    return undefined
  }
  let decoded: string
  if (bytes.length <= DECODE_CHUNK_BYTES) {
    decoded = iconv.decode(bytes, encoding)
  } else {
    const decoder = iconv.getDecoder(encoding)
    const chunks: string[] = []
    for (let offset = 0; offset < bytes.length; offset += DECODE_CHUNK_BYTES) {
      await setImmediate()
      chunks.push(decoder.write(bytes.subarray(offset, offset + DECODE_CHUNK_BYTES)))
    }
    chunks.push(decoder.end() ?? '')
    decoded = chunks.join('')
  }
  return decoded.includes('\uFFFD') || decoded.includes('\0') ? undefined : decoded
}
