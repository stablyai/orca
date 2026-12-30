export type HidingEscapeTable = {
  readonly prefilter: RegExp
  readonly b0: number
  readonly b1: number
  readonly b2: number
  readonly b3: number
  readonly highCodes: ReadonlySet<number> | null
}

const SOLIDUS_BIT = 1 << (0x2f - 32)
// Static constant regex prefilters (avoiding TS100058) let YARR skip non-matching escapes in C++.
// Most marker values use only [0x40..0x7f] (letters/underscore), skipping Go's \u003c/\u003e/\u0026 in one scan.
const ASCII_40_7F_ESCAPE_RE = /\\u00[4-7][0-9a-fA-F]/
const ASCII_ESCAPE_RE = /\\u00[0-7][0-9a-fA-F]/
const ASCII_OR_SOLIDUS_RE = /\\u00[0-7][0-9a-fA-F]|\\\//
const ANY_UNICODE_RE = /\\u[0-9a-fA-F]{4}/
const ANY_UNICODE_OR_SOLIDUS_RE = /\\u[0-9a-fA-F]{4}|\\\//

const HEX_NIBBLE = new Int8Array(128).fill(-1)
for (let i = 0; i < 10; i += 1) {
  HEX_NIBBLE[0x30 + i] = i
}
for (let i = 0; i < 6; i += 1) {
  HEX_NIBBLE[0x61 + i] = 10 + i
  HEX_NIBBLE[0x41 + i] = 10 + i
}

/**
 * Bitmask lookup for JSON escapes that can spell one of `values`' characters (`\u00XX`, `\/`, or `\uXXXX`),
 * avoiding runtime RegExp compilation (`TS100058`).
 */
export function buildHidingEscapeTable(values: readonly string[]): HidingEscapeTable | null {
  let b0 = 0
  let b1 = 0
  let b2 = 0
  let b3 = 0
  let highCodes: Set<number> | null = null
  for (const value of values) {
    for (let j = 0; j < value.length; j += 1) {
      const ch = value.charCodeAt(j)
      if (ch < 32) {
        b0 |= 1 << ch
      } else if (ch < 64) {
        b1 |= 1 << (ch - 32)
      } else if (ch < 96) {
        b2 |= 1 << (ch - 64)
      } else if (ch < 128) {
        b3 |= 1 << (ch - 96)
      } else {
        ;(highCodes ??= new Set()).add(ch)
      }
    }
  }
  if ((b0 | b1 | b2 | b3) === 0 && highCodes === null) {
    return null
  }
  const solidus = (b1 & SOLIDUS_BIT) !== 0
  const prefilter =
    highCodes !== null
      ? solidus
        ? ANY_UNICODE_OR_SOLIDUS_RE
        : ANY_UNICODE_RE
      : (b0 | b1) === 0
        ? ASCII_40_7F_ESCAPE_RE
        : solidus
          ? ASCII_OR_SOLIDUS_RE
          : ASCII_ESCAPE_RE
  return { prefilter, b0, b1, b2, b3, highCodes }
}

function tableHasAscii(table: HidingEscapeTable, cp: number): boolean {
  const mask = cp < 64 ? (cp < 32 ? table.b0 : table.b1) : cp < 96 ? table.b2 : table.b3
  return (mask & (1 << (cp & 31))) !== 0
}

export function hasHidingEscape(line: string, table: HidingEscapeTable): boolean {
  if ((table.b1 & SOLIDUS_BIT) !== 0 && line.includes('\\/')) {
    return true
  }
  const high = table.highCodes
  const len = line.length
  const needle = high === null ? '\\u00' : '\\u'
  let pos = line.indexOf(needle)
  while (pos !== -1 && pos + 5 < len) {
    if (high === null) {
      const c2 = line.charCodeAt(pos + 4)
      const c3 = line.charCodeAt(pos + 5)
      if ((c2 | c3) < 128) {
        const n2 = HEX_NIBBLE[c2]
        const n3 = HEX_NIBBLE[c3]
        if (n2 >= 0 && n2 < 8 && n3 >= 0 && tableHasAscii(table, (n2 << 4) | n3)) {
          return true
        }
      }
    } else {
      const c0 = line.charCodeAt(pos + 2)
      const c1 = line.charCodeAt(pos + 3)
      const c2 = line.charCodeAt(pos + 4)
      const c3 = line.charCodeAt(pos + 5)
      if ((c0 | c1 | c2 | c3) < 128) {
        const n0 = HEX_NIBBLE[c0]
        const n1 = HEX_NIBBLE[c1]
        const n2 = HEX_NIBBLE[c2]
        const n3 = HEX_NIBBLE[c3]
        if ((n0 | n1 | n2 | n3) >= 0) {
          const cp = (n0 << 12) | (n1 << 8) | (n2 << 4) | n3
          if (cp < 128 ? tableHasAscii(table, cp) : high.has(cp)) {
            return true
          }
        }
      }
    }
    pos = line.indexOf(needle, pos + needle.length)
  }
  return false
}
