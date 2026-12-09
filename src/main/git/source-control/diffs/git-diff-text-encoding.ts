import { isUtf8 } from 'node:buffer'
import { setImmediate } from 'node:timers/promises'
import type { GitDiffEncodingOptions } from '../../../../shared/git/diff/git-diff-encoding'
import { decodeLegacySingleByteCodepage } from './legacy-single-byte-codepages'
import {
  ENCODING_SAMPLE_BYTES,
  confidentNonLatinEncoding,
  guessEncodings
} from './git-diff-encoding-guess'

const DECODE_CHUNK_BYTES = 256 * 1024
const UTF8_BOM = Buffer.from([0xef, 0xbb, 0xbf])
const UTF16_LE_BOM = Buffer.from([0xff, 0xfe])
const UTF16_BE_BOM = Buffer.from([0xfe, 0xff])
const UTF32_LE_BOM = Buffer.from([0xff, 0xfe, 0, 0])

const WHATWG_DECODER_LABELS: Readonly<Partial<Record<string, string>>> = {
  utf16le: 'utf-16le',
  utf16be: 'utf-16be',
  gbk: 'gbk',
  gb18030: 'gb18030',
  gb2312: 'gb18030',
  big5: 'big5',
  cp950: 'big5',
  big5hkscs: 'big5',
  shiftjis: 'shift_jis',
  eucjp: 'euc-jp',
  euckr: 'euc-kr',
  windows1250: 'windows-1250',
  windows1251: 'windows-1251',
  windows1252: 'windows-1252',
  windows1253: 'windows-1253',
  windows1254: 'windows-1254',
  windows1255: 'windows-1255',
  windows1256: 'windows-1256',
  windows1257: 'windows-1257',
  windows1258: 'windows-1258',
  windows874: 'windows-874',
  iso88592: 'iso-8859-2',
  iso88593: 'iso-8859-3',
  iso88594: 'iso-8859-4',
  iso88595: 'iso-8859-5',
  iso88596: 'iso-8859-6',
  iso88597: 'iso-8859-7',
  iso88598: 'iso-8859-8',
  iso88599: 'windows-1254',
  iso885910: 'iso-8859-10',
  iso885911: 'windows-874',
  iso885913: 'iso-8859-13',
  iso885914: 'iso-8859-14',
  iso885915: 'iso-8859-15',
  iso885916: 'iso-8859-16',
  macroman: 'macintosh',
  macintosh: 'macintosh',
  cp866: 'ibm866',
  ibm866: 'ibm866',
  koi8r: 'koi8-r',
  koi8u: 'koi8-u'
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

export function isLegacyGitDiffText(bytes: Buffer): boolean {
  return !beginsWith(bytes, UTF8_BOM) && !utf16BomEncoding(bytes) && !isUtf8(bytes)
}

/** Decodes one diff's non-UTF-8 sides; guessed sides share an encoding unless their own confident guesses differ. */
export async function decodeLegacyGitDiffTexts(
  sides: readonly (Buffer | undefined)[],
  { fileEncoding, guessFileEncoding = true }: GitDiffEncodingOptions
): Promise<(string | undefined)[]> {
  const texts = await Promise.all(
    sides.map(async (bytes) => bytes && decodeWithExplicitEncoding(bytes, fileEncoding))
  )
  if (!guessFileEncoding) {
    return texts
  }
  const unread = sides.map((bytes, index) => (texts[index] === undefined ? bytes : undefined))
  const guessed = await decodeWithGuesses(unread)
  return texts.map((text, index) => text ?? guessed[index])
}

async function decodeWithExplicitEncoding(
  bytes: Buffer,
  fileEncoding: GitDiffEncodingOptions['fileEncoding']
): Promise<string | undefined> {
  if (!fileEncoding || fileEncoding === 'utf8') {
    return undefined
  }
  return fileEncoding === 'utf16le' || fileEncoding === 'utf16be'
    ? decodeGitDiffUtf16Text(bytes, fileEncoding, true)
    : decodeWithEncoding(bytes, fileEncoding)
}

async function decodeWithGuesses(
  sides: readonly (Buffer | undefined)[]
): Promise<(string | undefined)[]> {
  const samples = sides.map((bytes) => bytes?.subarray(0, ENCODING_SAMPLE_BYTES))
  const present = samples.filter((sample) => sample !== undefined)
  if (present.length === 0) {
    return sides.map(() => undefined)
  }
  const { analyse } = await import('chardet')
  const matches = samples.map((sample) => sample && analyse(sample)[0])
  // A confident non-Latin guess is final for its side; a Latin one stays open to the script guess.
  const confident = matches.map(confidentNonLatinEncoding)
  let texts = await Promise.all(
    sides.map(async (bytes, index) => {
      const encoding = confident[index]
      return bytes && encoding ? decodeWithEncoding(bytes, encoding) : undefined
    })
  )
  const ownGuesses = new Set(confident.filter((encoding) => encoding !== undefined))
  const undecoded = sides.some((bytes, index) => bytes && texts[index] === undefined)
  // Sides of one file share a guess so unchanged lines match, unless each side is sure of a different one.
  if (present.length > 1 && ownGuesses.size <= 1 && undecoded) {
    const sample = Buffer.concat(present)
    texts = await decodeWithSharedGuess(
      sides,
      texts,
      guessEncodings(analyse, sample, analyse(sample)[0])
    )
  }
  return Promise.all(
    texts.map(async (text, index) => {
      const sample = samples[index]
      if (text !== undefined || !sample || confident[index] !== undefined) {
        return text
      }
      const [own] = await decodeWithSharedGuess(
        [sides[index]],
        [undefined],
        guessEncodings(analyse, sample, matches[index])
      )
      return own
    })
  )
}

/** Decodes the sides without text with the first encoding that reads them all, else each with its first. */
async function decodeWithSharedGuess(
  sides: readonly (Buffer | undefined)[],
  texts: readonly (string | undefined)[],
  encodings: readonly string[]
): Promise<(string | undefined)[]> {
  const open = sides.map((bytes, index) => (texts[index] === undefined ? bytes : undefined))
  let firstReadable = texts
  for (const encoding of encodings) {
    const decoded = await Promise.all(
      open.map(async (bytes) => bytes && decodeWithEncoding(bytes, encoding))
    )
    if (decoded.every((text, index) => text !== undefined || open[index] === undefined)) {
      return texts.map((text, index) => text ?? decoded[index])
    }
    firstReadable = firstReadable.map((text, index) => text ?? decoded[index])
  }
  return firstReadable
}

async function decodeWithEncoding(bytes: Buffer, encoding: string): Promise<string | undefined> {
  if (encoding === 'iso88591') {
    const decoded = bytes.toString('latin1')
    return decoded.includes('\0') ? undefined : decoded
  }

  const whatwgLabel = WHATWG_DECODER_LABELS[encoding]
  if (!whatwgLabel) {
    return await decodeLegacySingleByteCodepage(bytes, encoding)
  }

  const expandEuros = (whatwgLabel === 'gbk' || whatwgLabel === 'gb18030') && bytes.includes(0x80)
  let decoded: string
  try {
    const decoder = new TextDecoder(whatwgLabel, { fatal: true })
    if (bytes.length <= DECODE_CHUNK_BYTES) {
      decoded = decoder.decode(
        expandEuros ? expandLoneGbkEuros(bytes, 0, bytes.length).chunk : bytes
      )
    } else {
      const chunks: string[] = []
      for (let offset = 0; offset < bytes.length;) {
        await setImmediate()
        const limit = Math.min(offset + DECODE_CHUNK_BYTES, bytes.length)
        const { chunk, end } = expandEuros
          ? expandLoneGbkEuros(bytes, offset, limit)
          : { chunk: bytes.subarray(offset, limit), end: limit }
        chunks.push(decoder.decode(chunk, { stream: true }))
        offset = end
      }
      chunks.push(decoder.decode())
      decoded = chunks.join('')
    }
  } catch {
    return undefined
  }
  return decoded.includes('\uFFFD') || decoded.includes('\0') ? undefined : decoded
}

// Electron's ICU rejects the lone 0x80 that CP936 and WHATWG read as €, so respell it as GB18030's A2 E3.
// Walks whole characters so a 0x80 trail byte stays put; `end` is the first boundary at or past `limit`.
function expandLoneGbkEuros(
  bytes: Buffer,
  start: number,
  limit: number
): { chunk: Buffer; end: number } {
  const euros: number[] = []
  let index = start
  while (index < limit) {
    const byte = bytes[index]
    if (byte === 0x80) {
      euros.push(index)
    }
    if (byte < 0x81 || byte === 0xff) {
      index++
      continue
    }
    const next = bytes[index + 1]
    // A 0x30-0x39 second byte starts a four-byte sequence; 0x40-0xFE except 0x7F is a two-byte trail.
    index +=
      next >= 0x30 && next <= 0x39 ? 4 : next >= 0x40 && next !== 0x7f && next !== 0xff ? 2 : 1
  }
  const end = Math.min(index, bytes.length)
  if (euros.length === 0) {
    return { chunk: bytes.subarray(start, end), end }
  }
  const chunk = Buffer.allocUnsafe(end - start + euros.length)
  let written = 0
  let nextEuro = 0
  for (let read = start; read < end; read++) {
    if (read === euros[nextEuro]) {
      chunk[written++] = 0xa2
      chunk[written++] = 0xe3
      nextEuro++
    } else {
      chunk[written++] = bytes[read]
    }
  }
  return { chunk, end }
}
