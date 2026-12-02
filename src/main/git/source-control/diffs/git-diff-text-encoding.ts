import { isUtf8 } from 'node:buffer'
import type { GitDiffEncodingOptions } from '../../../../shared/git/diff/git-diff-encoding'

const ENCODING_SAMPLE_BYTES = 64 * 1024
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

export function gitDiffUtf16Encoding(
  bytes: Buffer,
  encoding: GitDiffEncodingOptions['fileEncoding']
): 'utf-16le' | 'utf-16be' | undefined {
  if (beginsWith(bytes, UTF8_BOM) || beginsWith(bytes, UTF32_LE_BOM)) {
    return undefined
  }
  if (beginsWith(bytes, UTF16_LE_BOM)) {
    return 'utf-16le'
  }
  if (beginsWith(bytes, UTF16_BE_BOM)) {
    return 'utf-16be'
  }
  if (encoding === 'utf16le' || encoding === 'utf16be') {
    const zeroByteIndex = encoding === 'utf16le' ? 1 : 0
    const length = Math.min(bytes.length, 512)
    let sawZero = false
    for (let index = 0; index < length; index++) {
      if (bytes[index] === 0) {
        if (index % 2 !== zeroByteIndex) {
          return undefined
        }
        sawZero = true
      }
    }
    if (sawZero && bytes.length % 2 === 0) {
      return encoding === 'utf16le' ? 'utf-16le' : 'utf-16be'
    }
  }
  return undefined
}

export async function decodeLegacyGitDiffText(
  bytes: Buffer,
  { fileEncoding, guessFileEncoding }: GitDiffEncodingOptions
): Promise<string | undefined> {
  if (beginsWith(bytes, UTF8_BOM) || isUtf8(bytes)) {
    return undefined
  }
  if (fileEncoding && fileEncoding !== 'utf8') {
    const explicit = await decodeWithEncoding(bytes, fileEncoding)
    if (explicit !== undefined) {
      return explicit
    }
  }
  if (!guessFileEncoding) {
    return undefined
  }

  const { detect } = await import('jschardet')
  const { encoding } = detect(bytes.subarray(0, ENCODING_SAMPLE_BYTES))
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
  const decoded = iconv.decode(bytes, encoding)
  return decoded.includes('\uFFFD') || decoded.includes('\0') ? undefined : decoded
}
