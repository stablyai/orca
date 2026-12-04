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
const isAsciiSpace = (code: number) => code === 32 || (code >= 9 && code <= 13)
const isUnicodeSpaceCode = (code: number) =>
  code === 0xa0 ||
  code === 0x1680 ||
  (code >= 0x2000 && code <= 0x200a) ||
  code === 0x2028 ||
  code === 0x2029 ||
  code === 0x202f ||
  code === 0x205f ||
  code === 0x3000 ||
  code === 0xfeff

export const isSpaceCode = (code: number): boolean =>
  code < 0x80 ? isAsciiSpace(code) : isUnicodeSpaceCode(code)

const isAsciiWordCode = (code: number) =>
  (code >= 48 && code <= 57) || ((code | 32) >= 97 && (code | 32) <= 122)
const isAsciiPunctCode = (code: number) =>
  (code >= 33 && code <= 47) ||
  (code >= 58 && code <= 64) ||
  (code >= 91 && code <= 96) ||
  (code >= 123 && code <= 126)

function prevCharSlice(text: string, index: number, lowCode: number): string {
  if (lowCode >= 0xdc00 && lowCode <= 0xdfff && index >= 2) {
    const high = text.charCodeAt(index - 2)
    if (high >= 0xd800 && high <= 0xdbff) {
      return text.slice(index - 2, index)
    }
  }
  return text.slice(index - 1, index)
}

export function isSpaceBefore(text: string, index: number, forceSpace: boolean): boolean {
  return forceSpace || index <= 0 || isSpaceCode(text.charCodeAt(index - 1))
}

export function isSpaceAfter(text: string, index: number, forceSpace: boolean): boolean {
  return forceSpace || index >= text.length || isSpaceCode(text.charCodeAt(index))
}

export function isWordCharBefore(text: string, index: number): boolean {
  const code = text.charCodeAt(index - 1)
  return code < 0x80 ? isAsciiWordCode(code) : WORD_CHAR.test(prevCharSlice(text, index, code))
}

export function isWordCharAfter(text: string, index: number): boolean {
  const code = text.charCodeAt(index)
  return code < 0x80 ? isAsciiWordCode(code) : WORD_CHAR.test(text.slice(index, index + 2))
}

export function isPunctBefore(text: string, index: number, forceSpace: boolean): boolean {
  if (forceSpace || index <= 0) {
    return false
  }
  const code = text.charCodeAt(index - 1)
  return code < 0x80 ? isAsciiPunctCode(code) : UNICODE_PUNCT.test(prevCharSlice(text, index, code))
}

export function isPunctAfter(text: string, index: number, forceSpace: boolean): boolean {
  if (forceSpace || index >= text.length) {
    return false
  }
  const code = text.charCodeAt(index)
  return code < 0x80 ? isAsciiPunctCode(code) : UNICODE_PUNCT.test(text.slice(index, index + 2))
}

// CommonMark punctuation-aware flanking for `*` and `_`, and whitespace flanking for `~~`.
export function classifyDelimiterFlanking(
  text: string,
  start: number,
  end: number,
  char: '*' | '_' | '~',
  allowLineBreaks: boolean,
  lastWasBreak: boolean
): { canOpen: boolean; canClose: boolean } {
  // Fast exit for intraword underscores (`snake_case`, `é_é`) before touching space/punct regexes.
  const isUnder = char === '_'
  const wordBefore = isUnder && isWordCharBefore(text, start)
  const wordAfter = isUnder && isWordCharAfter(text, end)
  if (wordBefore && wordAfter) {
    return { canOpen: false, canClose: false }
  }
  let afterIsBreak = false
  if (allowLineBreaks && text[end] === '<') {
    BR_AT.lastIndex = end
    afterIsBreak = BR_AT.test(text)
  }
  const beforeSpace = isSpaceBefore(text, start, lastWasBreak)
  const afterSpace = isSpaceAfter(text, end, afterIsBreak)
  if (char === '~') {
    return { canOpen: !afterSpace, canClose: !beforeSpace }
  }
  const beforePunct = !wordBefore && isPunctBefore(text, start, lastWasBreak)
  const afterPunct = !wordAfter && isPunctAfter(text, end, afterIsBreak)
  const leftFlanking = !afterSpace && (!afterPunct || beforeSpace || beforePunct)
  const rightFlanking = !beforeSpace && (!beforePunct || afterSpace || afterPunct)
  return isUnder
    ? { canOpen: leftFlanking && !wordBefore, canClose: rightFlanking && !wordAfter }
    : { canOpen: leftFlanking, canClose: rightFlanking }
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
    if ((oFlags & FLAG_OPEN_STRONG) !== 0 || (closerFlags & FLAG_CLOSE_STRONG) !== 0) {
      return 0
    }
    return oCount >= 2 && closerCount >= 2 ? 2 : 0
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
): { matched: boolean; bottomSlot: number } {
  const runLen = end - start
  if (ch === 2 && runLen !== 2 && runLen !== 4) {
    return { matched: false, bottomSlot: -1 }
  }
  const { canOpen, canClose } = classifyDelimiterFlanking(
    text,
    start,
    end,
    char,
    allowLineBreaks,
    false
  )
  if (!canClose) {
    return { matched: false, bottomSlot: -1 }
  }
  const mode = ch === 2 ? 0 : runLen === 1 ? 1 : 0
  const bottomSlot = ch === 2 ? 36 : ch * 18 + mode * 6 + (runLen % 3) * 2 + (canOpen ? 1 : 0)
  const bottom = openersBottom ? openersBottom[bottomSlot]! : -1
  let idx = tail
  while (idx > bottom) {
    const ob = idx * DELIM_STRIDE
    if (ch === 1 && d[ob + D_UNDER]! < underscoreId) {
      break
    }
    if (runLen === 1 && d[ob + D_LINE]! < lineId) {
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
      return { matched: true, bottomSlot: -1 }
    }
    idx = d[ob + D_PREV]!
  }
  return { matched: false, bottomSlot }
}

export function findMatchingOpener(
  d: number[],
  closerIdx: number,
  openersBottom: number[] | null
): { found: number; use: 0 | 1 | 2; bottomSlot: number } {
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
  const mode = ch === 2 ? 0 : curCount === 1 || closeStrong ? 1 : closeEm ? 2 : 0
  const bottomSlot = ch === 2 ? 36 : ch * 18 + mode * 6 + (orig % 3) * 2 + (closerCanOpen ? 1 : 0)
  const bottom = openersBottom ? openersBottom[bottomSlot]! : -1
  let openerIdx = d[cb + D_PREV]!
  while (openerIdx > bottom) {
    const use = canMatchDelimiter(d, openerIdx, ch, curCount, orig, cFlags, closerLine, closerUnder)
    if (use !== 0) {
      return { found: openerIdx, use, bottomSlot }
    }
    openerIdx = d[openerIdx * DELIM_STRIDE + D_PREV]!
  }
  return { found: -1, use: 0, bottomSlot }
}
