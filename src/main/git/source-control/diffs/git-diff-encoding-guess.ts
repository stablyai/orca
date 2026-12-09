import type { Match } from 'chardet'

export type AnalyseSample = (sample: Buffer) => Promise<Match | undefined>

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

/** Candidates in order: a confident non-Latin guess alone, else the script guess, then the Latin one. */
export async function guessEncodings(
  analyse: AnalyseSample,
  sample: Buffer,
  match: Match | undefined
): Promise<string[]> {
  const nonLatin = confidentNonLatinEncoding(match)
  if (nonLatin !== undefined) {
    return [nonLatin]
  }
  // A script guess that leaves bytes undecoded is wrong; the Latin guess still shows readable text.
  return [await guessNonLatinScript(analyse, sample), confidentEncoding(match)].filter(
    (encoding) => encoding !== undefined
  )
}

async function guessNonLatinScript(
  analyse: AnalyseSample,
  sample: Buffer
): Promise<string | undefined> {
  if (!hasNonLatinWords(sample)) {
    return undefined
  }
  const lines = linesWithHighBytes(sample)
  const match = await analyse(lines)
  const name = match ? normalizeEncodingName(match.name) : ''
  // CJK text tops chardet's multi-byte models; CP866 text reports no model, ASCII or a single-byte one.
  if (!isSingleByteOrAsciiModel(name)) {
    return undefined
  }
  // chardet has no CP866 model: CP866 letters moved to their Windows-1251 bytes outscore the shifted read it
  // reports instead (Hebrew, ASCII, Latin), while genuine Windows-1251 moved again scores at or near zero.
  const asWindows1251 = await analyse(lines.map(cp866ToWindows1251))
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

export function hasConfidentGuess(match: Match | undefined): boolean {
  return confidentEncoding(match) !== undefined
}

function confidentNonLatinEncoding(match: Match | undefined): string | undefined {
  const guess = confidentEncoding(match)
  return guess !== undefined && !LATIN_SINGLE_BYTE_ENCODINGS.has(guess) ? guess : undefined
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

function hasNonLatinWords(sample: Buffer): boolean {
  const { highBytes, wordBytes } = countNonLatinWordBytes(sample)
  return wordBytes >= MINIMUM_SCRIPT_WORD_BYTES && wordBytes * 2 >= highBytes
}

/** A Latin read of script-shaped words yields to the other diff side's script, which this side's own
 * sample could not guess (too few words, or chardet's line model picked a code page that cannot read it). */
export function prefersPairedScript(
  sample: Buffer,
  ownEncoding: string,
  pairedEncoding: string
): boolean {
  if (
    !LATIN_SINGLE_BYTE_ENCODINGS.has(ownEncoding) ||
    !(pairedEncoding === 'ibm866' || NON_LATIN_SINGLE_BYTE_ENCODINGS.has(pairedEncoding))
  ) {
    return false
  }
  const { highBytes, wordBytes } = countNonLatinWordBytes(sample)
  return wordBytes > 0 && wordBytes * 2 >= highBytes
}

// Cyrillic, Greek, Hebrew and Arabic words are runs of high bytes; Latin text puts accents inside ASCII words.
function countNonLatinWordBytes(sample: Buffer): { highBytes: number; wordBytes: number } {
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
  return { highBytes, wordBytes }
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
