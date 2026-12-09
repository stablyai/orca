import { isUtf8 } from 'node:buffer'
import { setImmediate } from 'node:timers/promises'
import type { Match } from 'chardet'
import type { GitDiffEncodingOptions } from '../../../../shared/git/diff/git-diff-encoding'
import { decodeLegacySingleByteCodepage } from './legacy-single-byte-codepages'
import {
  type AnalyseSample,
  guessEncodings,
  hasConfidentGuess,
  prefersPairedScript
} from './git-diff-encoding-guess'

// Combined diffs guess several sides on the same runtime thread.
const ENCODING_SAMPLE_BYTES = 8 * 1024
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

type DiffSides<T> = [T, T]

/** Decodes a diff's non-UTF-8 sides; a side's own confident guess wins, and unsure sides share one guess. */
export async function decodeLegacyGitDiffTexts(
  [left, right]: Readonly<DiffSides<Buffer | undefined>>,
  { fileEncoding, guessFileEncoding = true }: GitDiffEncodingOptions
): Promise<DiffSides<string | undefined>> {
  const [leftText, rightText] = await Promise.all([
    left && decodeWithExplicitEncoding(left, fileEncoding),
    right && decodeWithExplicitEncoding(right, fileEncoding)
  ])
  if (!guessFileEncoding) {
    return [leftText, rightText]
  }
  const [leftGuess, rightGuess] = await decodeWithGuesses([
    leftText === undefined ? left : undefined,
    rightText === undefined ? right : undefined
  ])
  return [leftText ?? leftGuess, rightText ?? rightGuess]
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

type SideGuess = { bytes: Buffer; sample: Buffer; match: Match | undefined; confident: boolean }
type DecodedSide = { text: string; encoding: string }

async function decodeWithGuesses([left, right]: Readonly<DiffSides<Buffer | undefined>>): Promise<
  DiffSides<string | undefined>
> {
  if (!left && !right) {
    return [undefined, undefined]
  }
  const chardet = await import('chardet')
  let analysedBytes = 0
  // chardet is synchronous, so a diff analyses at most two samples' worth per task before yielding.
  const analyse: AnalyseSample = async (sample) => {
    if (analysedBytes + sample.length > 2 * ENCODING_SAMPLE_BYTES) {
      await setImmediate()
      analysedBytes = 0
    }
    analysedBytes += sample.length
    return chardet.analyse(sample)[0]
  }
  const leftSide = left && (await guessSide(analyse, left))
  const rightSide = right && (await guessSide(analyse, right))
  // A side's own confident guess that reads it is kept, so a conversion keeps each side's encoding.
  const leftOwn = leftSide?.confident ? await decodeWithOwnGuess(analyse, leftSide) : undefined
  const rightOwn = rightSide?.confident ? await decodeWithOwnGuess(analyse, rightSide) : undefined
  if (leftSide && rightSide && leftOwn === undefined && rightOwn === undefined) {
    // Neither side reads with its own confident guess, so both share one and unchanged lines match.
    const sample = Buffer.concat([leftSide.sample, rightSide.sample])
    return decodeWithSharedGuess(
      [leftSide.bytes, rightSide.bytes],
      await guessEncodings(analyse, sample, await analyse(sample))
    )
  }
  // A confident side's candidates were already tried; an unsure one next to a decoded side uses its own.
  const decodeUnsureSide = async (
    side: SideGuess | undefined,
    own: DecodedSide | undefined
  ): Promise<DecodedSide | undefined> =>
    own ?? (side && !side.confident ? await decodeWithOwnGuess(analyse, side) : undefined)
  const leftDecoded = await decodeUnsureSide(leftSide, leftOwn)
  const rightDecoded = await decodeUnsureSide(rightSide, rightOwn)
  return Promise.all([
    decodeWithPairedScript(leftSide, leftDecoded, rightDecoded),
    decodeWithPairedScript(rightSide, rightDecoded, leftDecoded)
  ])
}

// A Latin read next to the other side's script read would split unchanged lines between the sides.
async function decodeWithPairedScript(
  side: SideGuess | undefined,
  own: DecodedSide | undefined,
  other: DecodedSide | undefined
): Promise<string | undefined> {
  return side && own && other && prefersPairedScript(side.sample, own.encoding, other.encoding)
    ? ((await decodeWithEncoding(side.bytes, other.encoding)) ?? own.text)
    : own?.text
}

async function guessSide(analyse: AnalyseSample, bytes: Buffer): Promise<SideGuess> {
  const sample = bytes.subarray(0, ENCODING_SAMPLE_BYTES)
  const match = await analyse(sample)
  return { bytes, sample, match, confident: hasConfidentGuess(match) }
}

async function decodeWithOwnGuess(
  analyse: AnalyseSample,
  { bytes, sample, match }: SideGuess
): Promise<DecodedSide | undefined> {
  return decodeWithFirstReadable(bytes, await guessEncodings(analyse, sample, match))
}

async function decodeWithFirstReadable(
  bytes: Buffer,
  encodings: readonly string[]
): Promise<DecodedSide | undefined> {
  for (const encoding of encodings) {
    const text = await decodeWithEncoding(bytes, encoding)
    if (text !== undefined) {
      return { text, encoding }
    }
  }
  return undefined
}

/** The first encoding that reads both sides, else each side's first readable one. */
async function decodeWithSharedGuess(
  [left, right]: Readonly<DiffSides<Buffer>>,
  encodings: readonly string[]
): Promise<DiffSides<string | undefined>> {
  let leftFirst: string | undefined
  let rightFirst: string | undefined
  for (const encoding of encodings) {
    const [leftText, rightText] = await Promise.all([
      decodeWithEncoding(left, encoding),
      decodeWithEncoding(right, encoding)
    ])
    if (leftText !== undefined && rightText !== undefined) {
      return [leftText, rightText]
    }
    leftFirst ??= leftText
    rightFirst ??= rightText
  }
  return [leftFirst, rightFirst]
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
