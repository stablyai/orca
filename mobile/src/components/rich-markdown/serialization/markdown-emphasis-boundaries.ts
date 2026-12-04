const WORD_CHAR = /^[\p{L}\p{M}\p{N}]/u
const UNICODE_PUNCT = /^[\p{P}\p{S}]/u
const BR_AT = /<[bB][rR][ \t]*\/?>/y

export const DELIM_STRIDE = 15
export const PAIR_STRIDE = 5

const D_CHAR = 0
const D_ORIG = 4
const D_COUNT = 5
const D_FLAGS = 6
const D_LINE = 7
const D_UNDER = 8
const D_PREV = 9

const FLAG_CAN_OPEN = 1
const FLAG_CAN_CLOSE = 2
const FLAG_OPEN_STRONG = 4
const FLAG_OPEN_EM = 8
const FLAG_CLOSE_STRONG = 16
const FLAG_CLOSE_EM = 32

// ASCII and Unicode whitespace checked by char code: regexes cost far more per call on iOS JavaScriptCore.
export const isSpaceCode = (c: number): boolean =>
  c < 0x80
    ? c === 32 || (c >= 9 && c <= 13)
    : c === 0xa0 ||
      c === 0x1680 ||
      (c >= 0x2000 && c <= 0x200a) ||
      c === 0x2028 ||
      c === 0x2029 ||
      c === 0x202f ||
      c === 0x205f ||
      c === 0x3000 ||
      c === 0xfeff

const isAsciiWord = (c: number) => (c >= 48 && c <= 57) || ((c | 32) >= 97 && (c | 32) <= 122)
const isAsciiPunct = (c: number) =>
  (c >= 33 && c <= 47) || (c >= 58 && c <= 64) || (c >= 91 && c <= 96) || (c >= 123 && c <= 126)

function charSlice(text: string, i: number, before: boolean, code: number): string {
  if (!before) {
    return text.slice(i, i + 2)
  }
  if (code >= 0xdc00 && code <= 0xdfff && i >= 2) {
    const h = text.charCodeAt(i - 2)
    if (h >= 0xd800 && h <= 0xdbff) {
      return text.slice(i - 2, i)
    }
  }
  return text.slice(i - 1, i)
}

export const isSpaceAt = (text: string, i: number, before: boolean, force: boolean): boolean =>
  force || (before ? i <= 0 : i >= text.length) || isSpaceCode(text.charCodeAt(before ? i - 1 : i))

export function isWordAt(text: string, i: number, before: boolean): boolean {
  const c = text.charCodeAt(before ? i - 1 : i)
  return c < 0x80 ? isAsciiWord(c) : WORD_CHAR.test(charSlice(text, i, before, c))
}

export function isPunctAt(text: string, i: number, before: boolean, force: boolean): boolean {
  if (force || (before ? i <= 0 : i >= text.length)) {
    return false
  }
  const c = text.charCodeAt(before ? i - 1 : i)
  return c < 0x80 ? isAsciiPunct(c) : UNICODE_PUNCT.test(charSlice(text, i, before, c))
}

// CommonMark punctuation-aware flanking for `*` and `_`, and whitespace flanking for `~~`.
// Returns bitmask: 1 = canOpen, 2 = canClose.
export function classifyFlanking(
  text: string,
  start: number,
  end: number,
  char: '*' | '_' | '~',
  allowLineBreaks: boolean,
  lastWasBreak: boolean
): number {
  const isUnder = char === '_'
  const wordBefore = isUnder && isWordAt(text, start, true)
  const wordAfter = isUnder && isWordAt(text, end, false)
  if (wordBefore && wordAfter) {
    return 0
  }
  let afterIsBreak = false
  if (allowLineBreaks && text[end] === '<') {
    BR_AT.lastIndex = end
    afterIsBreak = BR_AT.test(text)
  }
  const beforeSpace = isSpaceAt(text, start, true, lastWasBreak)
  const afterSpace = isSpaceAt(text, end, false, afterIsBreak)
  if (char === '~') {
    return (afterSpace ? 0 : 1) | (beforeSpace ? 0 : 2)
  }
  const beforePunct = !wordBefore && isPunctAt(text, start, true, lastWasBreak)
  const afterPunct = !wordAfter && isPunctAt(text, end, false, afterIsBreak)
  const left = !afterSpace && (!afterPunct || beforeSpace || beforePunct)
  const right = !beforeSpace && (!beforePunct || afterSpace || afterPunct)
  return (left && (!isUnder || !wordBefore) ? 1 : 0) | (right && (!isUnder || !wordAfter) ? 2 : 0)
}

export function canMatchDelimiter(
  d: number[],
  openerIdx: number,
  ch: number,
  closerCount: number,
  closerOrig: number,
  closerFlags: number,
  closerLine: number,
  closerUnder: number
): 0 | 1 | 2 {
  const ob = openerIdx * DELIM_STRIDE
  if (d[ob + D_CHAR] !== ch) {
    return 0
  }
  const oFlags = d[ob + D_FLAGS]!
  const oCount = d[ob + D_COUNT]!
  if ((oFlags & FLAG_CAN_OPEN) === 0 || oCount === 0) {
    return 0
  }
  if (ch === 2) {
    return (oFlags & FLAG_OPEN_STRONG) === 0 &&
      (closerFlags & FLAG_CLOSE_STRONG) === 0 &&
      oCount >= 2 &&
      closerCount >= 2
      ? 2
      : 0
  }
  const use: 1 | 2 = oCount >= 2 && closerCount >= 2 ? 2 : 1
  if (
    use === 2
      ? (oFlags & FLAG_OPEN_STRONG) !== 0 || (closerFlags & FLAG_CLOSE_STRONG) !== 0
      : (oFlags & FLAG_OPEN_EM) !== 0 || (closerFlags & FLAG_CLOSE_EM) !== 0
  ) {
    return 0
  }
  // CommonMark Rule 9/10 applies to original delimiter run lengths for both `*` and `_`.
  if ((oFlags & FLAG_CAN_CLOSE) !== 0 || (closerFlags & FLAG_CAN_OPEN) !== 0) {
    const oOrig = d[ob + D_ORIG]!
    if ((oOrig + closerOrig) % 3 === 0 && (oOrig % 3 !== 0 || closerOrig % 3 !== 0)) {
      return 0
    }
  }
  if (use === 1 && d[ob + D_LINE] !== closerLine) {
    return 0
  }
  return ch === 1 && d[ob + D_UNDER] !== closerUnder ? 0 : use
}

// Returns -2 if matched, -1 if not a closer, or bottomSlot >= 0 on miss.
export function canBareUrlCloseDelimiter(
  text: string,
  allowLineBreaks: boolean,
  d: number[],
  tail: number,
  openersBottom: number[] | null,
  ch: number,
  char: '*' | '_' | '~',
  start: number,
  end: number,
  lineId: number,
  underscoreId: number
): number {
  const runLen = end - start
  if (ch === 2 && runLen !== 2 && runLen !== 4) {
    return -1
  }
  const flank = classifyFlanking(text, start, end, char, allowLineBreaks, false)
  if ((flank & 2) === 0) {
    return -1
  }
  const canOpen = (flank & 1) !== 0
  const mode = ch === 2 ? 0 : runLen === 1 ? 1 : 0
  const bottomSlot = ch === 2 ? 48 : ch * 24 + mode * 6 + (runLen % 3) * 2 + (canOpen ? 1 : 0)
  const bottom = openersBottom ? openersBottom[bottomSlot]! : -1
  let idx = tail
  while (idx > bottom) {
    const ob = idx * DELIM_STRIDE
    if (
      (ch === 1 && d[ob + D_UNDER]! < underscoreId) ||
      (runLen === 1 && d[ob + D_LINE]! < lineId)
    ) {
      break
    }
    if (
      canMatchDelimiter(
        d,
        idx,
        ch,
        runLen,
        runLen,
        canOpen ? FLAG_CAN_OPEN : 0,
        lineId,
        underscoreId
      ) !== 0
    ) {
      return -2
    }
    idx = d[ob + D_PREV]!
  }
  return bottomSlot
}

// Returns [foundIdx, use, bottomSlot].
export function findMatchingOpener(
  d: number[],
  closerIdx: number,
  openersBottom: number[] | null
): [number, 0 | 1 | 2, number] {
  const cb = closerIdx * DELIM_STRIDE
  const ch = d[cb + D_CHAR]!
  const curCount = d[cb + D_COUNT]!
  const orig = d[cb + D_ORIG]!
  const cFlags = d[cb + D_FLAGS]!
  const closerLine = d[cb + D_LINE]!
  const closerUnder = d[cb + D_UNDER]!
  const closerCanOpen = (cFlags & FLAG_CAN_OPEN) !== 0
  const closeStrong = (cFlags & FLAG_CLOSE_STRONG) !== 0
  const closeEm = (cFlags & FLAG_CLOSE_EM) !== 0
  const mode = ch === 2 ? 0 : curCount === 1 ? 1 : closeStrong ? 3 : closeEm ? 2 : 0
  const bottomSlot = ch === 2 ? 48 : ch * 24 + mode * 6 + (orig % 3) * 2 + (closerCanOpen ? 1 : 0)
  const bottom = openersBottom ? openersBottom[bottomSlot]! : -1
  let openerIdx = d[cb + D_PREV]!
  while (openerIdx > bottom) {
    const use = canMatchDelimiter(d, openerIdx, ch, curCount, orig, cFlags, closerLine, closerUnder)
    if (use !== 0) {
      return [openerIdx, use, bottomSlot]
    }
    openerIdx = d[openerIdx * DELIM_STRIDE + D_PREV]!
  }
  return [-1, 0, bottomSlot]
}
