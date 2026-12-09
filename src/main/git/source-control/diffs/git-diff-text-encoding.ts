import { isUtf8 } from 'node:buffer'
import { setImmediate } from 'node:timers/promises'
import type { Match, analyse as chardetAnalyse } from 'chardet'
import type { GitDiffEncodingOptions } from '../../../../shared/git/diff/git-diff-encoding'
import { decodeLegacySingleByteCodepage } from './legacy-single-byte-codepages'

// Combined diffs guess several sides on the same runtime thread.
const ENCODING_SAMPLE_BYTES = 8 * 1024
// ICU/chardet scores 0-100: multi-byte matches hit 100, short SBCS sentences score ~55+, and weak guesses <= 25.
const MINIMUM_GUESS_CONFIDENCE = 50
// chardet scores single-byte models by trigrams of the whole sample, so ASCII code lifts its Latin models.
const LATIN_SINGLE_BYTE_ENCODINGS = new Set([
  'iso88591',
  'windows1252',
  'iso88592',
  'windows1250',
  'iso88599',
  'windows1254',
  'windows1257',
  'windows1258'
])
const NON_LATIN_SINGLE_BYTE_ENCODINGS = new Set([
  'windows1251',
  'koi8r',
  'iso88595',
  'windows1253',
  'iso88597',
  'windows1255',
  'iso88598',
  'windows1256',
  'iso88596'
])
// Two short Russian comments score ~28 on their own lines; fewer than 32 letters are too few to score.
const MINIMUM_SCRIPT_GUESS_CONFIDENCE = 25
const MINIMUM_SCRIPT_WORD_BYTES = 32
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

/** Decodes one diff's non-UTF-8 sides; the guessed ones share an encoding so unchanged lines match. */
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
  const guessed = await decodeWithSharedGuess(unread)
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

async function decodeWithSharedGuess(
  sides: readonly (Buffer | undefined)[]
): Promise<(string | undefined)[]> {
  let texts: (string | undefined)[] = sides.map(() => undefined)
  for (const encoding of await guessEncodings(sides)) {
    const decoded = await Promise.all(
      sides.map(async (bytes) => bytes && decodeWithEncoding(bytes, encoding))
    )
    if (decoded.every((text, index) => text !== undefined || sides[index] === undefined)) {
      return decoded
    }
    // No guess reads every side: each side keeps the first guess that reads it.
    texts = texts.map((text, index) => text ?? decoded[index])
  }
  return texts
}

/** Candidates in order: a confident non-Latin guess alone, else the script guess, then the Latin one. */
async function guessEncodings(sides: readonly (Buffer | undefined)[]): Promise<string[]> {
  const samples = sides.flatMap((bytes) =>
    bytes ? [bytes.subarray(0, ENCODING_SAMPLE_BYTES)] : []
  )
  if (samples.length === 0) {
    return []
  }
  const { analyse } = await import('chardet')
  const sample = samples.length === 1 ? samples[0] : Buffer.concat(samples)
  const guess = confidentEncoding(analyse(sample)[0])
  if (guess !== undefined && !LATIN_SINGLE_BYTE_ENCODINGS.has(guess)) {
    return [guess]
  }
  // A script guess that leaves bytes undecoded is wrong; the Latin guess still shows readable text.
  return [guessNonLatinScript(analyse, sample), guess].filter((encoding) => encoding !== undefined)
}

function guessNonLatinScript(analyse: typeof chardetAnalyse, sample: Buffer): string | undefined {
  if (!hasNonLatinWords(sample)) {
    return undefined
  }
  const lines = linesWithHighBytes(sample)
  const [match] = analyse(lines)
  const name = match ? normalizeEncodingName(match.name) : ''
  // CJK text tops chardet's multi-byte models; CP866 text reports no model, ASCII or a single-byte one.
  if (!isSingleByteOrAsciiModel(name)) {
    return undefined
  }
  // chardet has no CP866 model: CP866 letters moved to their Windows-1251 bytes outscore the shifted read it
  // reports instead (Hebrew, ASCII, Latin), while genuine Windows-1251 moved again scores at or near zero.
  const [asWindows1251] = analyse(lines.map(cp866ToWindows1251))
  const cp866Confidence =
    asWindows1251 && normalizeEncodingName(asWindows1251.name) === 'windows1251'
      ? asWindows1251.confidence
      : 0
  if (
    cp866Confidence >= MINIMUM_SCRIPT_GUESS_CONFIDENCE &&
    cp866Confidence >= (match?.confidence ?? 0)
  ) {
    return 'ibm866'
  }
  return match &&
    NON_LATIN_SINGLE_BYTE_ENCODINGS.has(name) &&
    match.confidence >= MINIMUM_SCRIPT_GUESS_CONFIDENCE
    ? name
    : undefined
}

function isSingleByteOrAsciiModel(name: string): boolean {
  return (
    name === '' ||
    name === 'ascii' ||
    NON_LATIN_SINGLE_BYTE_ENCODINGS.has(name) ||
    LATIN_SINGLE_BYTE_ENCODINGS.has(name)
  )
}

function confidentEncoding(match: Match | undefined): string | undefined {
  if (!match || match.confidence < MINIMUM_GUESS_CONFIDENCE) {
    return undefined
  }
  const name = normalizeEncodingName(match.name)
  return name && name !== 'ascii' && !name.startsWith('utf') ? name : undefined
}

function normalizeEncodingName(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]/g, '')
}

// Cyrillic, Greek, Hebrew and Arabic words are runs of high bytes; Latin text puts accents inside ASCII words.
function hasNonLatinWords(sample: Buffer): boolean {
  let highBytes = 0
  let wordBytes = 0
  for (let start = 0; start < sample.length;) {
    if (sample[start] < 0x80) {
      start++
      continue
    }
    let end = start + 1
    while (end < sample.length && sample[end] >= 0x80) {
      end++
    }
    highBytes += end - start
    if (end - start > 1 && !isAsciiLetter(sample[start - 1]) && !isAsciiLetter(sample[end])) {
      wordBytes += end - start
    }
    start = end
  }
  return wordBytes >= MINIMUM_SCRIPT_WORD_BYTES && wordBytes * 2 >= highBytes
}

function isAsciiLetter(byte: number | undefined): boolean {
  const lower = (byte ?? 0) | 0x20
  return lower >= 0x61 && lower <= 0x7a
}

function linesWithHighBytes(sample: Buffer): Buffer {
  const lines: Buffer[] = []
  for (let start = 0; start < sample.length;) {
    const newline = sample.indexOf(0x0a, start)
    const end = newline === -1 ? sample.length : newline + 1
    const line = sample.subarray(start, end)
    if (line.some((byte) => byte >= 0x80)) {
      lines.push(line)
    }
    start = end
  }
  return Buffer.concat(lines)
}

// CP866 keeps Cyrillic at 0x80-0xAF and 0xE0-0xEF; Windows-1251 keeps the same letters at 0xC0-0xFF.
function cp866ToWindows1251(byte: number): number {
  if (byte < 0x80) {
    return byte
  }
  if (byte <= 0xaf) {
    return byte + 0x40
  }
  return byte >= 0xe0 && byte <= 0xef ? byte + 0x10 : 0x20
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
