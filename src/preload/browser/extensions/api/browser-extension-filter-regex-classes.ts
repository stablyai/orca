/** Characters for the RE2 filter-regex parser: escapes, Perl, POSIX and Unicode classes, case folding. */

export type CharTest = (codePoint: number) => boolean
export type CodePointRange = readonly [number, number]

export const MAX_CODE_POINT = 0x10ffff

// RE2's Perl and POSIX classes are ASCII-only.
const DIGIT: CodePointRange[] = [[48, 57]]
const WORD: CodePointRange[] = [
  [48, 57],
  [65, 90],
  [95, 95],
  [97, 122]
]
const PERL_CLASSES = new Map<string, CodePointRange[]>([
  ['d', DIGIT],
  [
    's',
    [
      [9, 10],
      [12, 13],
      [32, 32]
    ]
  ],
  ['w', WORD]
])
const POSIX_CLASSES = new Map<string, CodePointRange[]>([
  [
    'alnum',
    [
      [48, 57],
      [65, 90],
      [97, 122]
    ]
  ],
  [
    'alpha',
    [
      [65, 90],
      [97, 122]
    ]
  ],
  ['ascii', [[0, 127]]],
  [
    'blank',
    [
      [9, 9],
      [32, 32]
    ]
  ],
  [
    'cntrl',
    [
      [0, 31],
      [127, 127]
    ]
  ],
  ['digit', DIGIT],
  ['graph', [[33, 126]]],
  ['lower', [[97, 122]]],
  ['print', [[32, 126]]],
  [
    'punct',
    [
      [33, 47],
      [58, 64],
      [91, 96],
      [123, 126]
    ]
  ],
  [
    'space',
    [
      [9, 13],
      [32, 32]
    ]
  ],
  ['upper', [[65, 90]]],
  ['word', WORD],
  [
    'xdigit',
    [
      [48, 57],
      [65, 70],
      [97, 102]
    ]
  ]
])

const complement = (ranges: CodePointRange[]): CodePointRange[] => {
  const out: CodePointRange[] = []
  let next = 0
  for (const [lo, hi] of ranges.toSorted((a, b) => a[0] - b[0])) {
    if (lo > next) {
      out.push([next, lo - 1])
    }
    next = Math.max(next, hi + 1)
  }
  if (next <= MAX_CODE_POINT) {
    out.push([next, MAX_CODE_POINT])
  }
  return out
}

/** `\d`, `\S`, ...: the letter after the backslash. */
export const perlClassRanges = (letter: string): CodePointRange[] | null => {
  const lower = letter.toLowerCase()
  const ranges = PERL_CLASSES.get(lower)
  if (!ranges) {
    return null
  }
  return letter === lower ? ranges : complement(ranges)
}

/** `[:alpha:]`, `[:^alpha:]`: the name between the colons. */
export const posixClassRanges = (name: string, fold = false): CodePointRange[] | null => {
  const negated = name.startsWith('^')
  const base = negated ? name.slice(1) : name
  const ranges = POSIX_CLASSES.get(base)
  if (!ranges) {
    return null
  }
  if (!negated) {
    return ranges
  }
  // Why: under (?i), [:^lower:] / [:^upper:] must exclude both cases before complementing.
  const effective =
    fold && (base === 'lower' || base === 'upper') ? (POSIX_CLASSES.get('alpha') ?? ranges) : ranges
  return complement(effective)
}

/** `\pL`, `\p{Greek}`, `\p{^Lu}`: RE2 names a general category or a script. */
export const unicodePropertyTest = (name: string, negated: boolean): CharTest | null => {
  const inverted = name.startsWith('^')
  const bare = inverted ? name.slice(1) : name
  if (!/^[A-Za-z_]+$/.test(bare)) {
    return null
  }
  for (const property of [bare, `Script=${bare}`]) {
    try {
      const single = new RegExp(`^\\p{${property}}$`, 'u')
      return (codePoint) => single.test(String.fromCodePoint(codePoint)) !== (negated !== inverted)
    } catch {
      // Not a name JS knows in this form.
    }
  }
  return null
}

export const foldVariants = (codePoint: number): number[] => {
  if (codePoint < 128) {
    const lower = codePoint | 32
    return lower >= 97 && lower <= 122 ? [codePoint, codePoint ^ 32] : [codePoint]
  }
  const out = [codePoint]
  const char = String.fromCodePoint(codePoint)
  for (const cased of [char.toLowerCase(), char.toUpperCase()]) {
    const variant = cased.codePointAt(0)
    if (
      variant !== undefined &&
      variant !== codePoint &&
      cased.length === (variant > 0xffff ? 2 : 1)
    ) {
      out.push(variant)
    }
  }
  return out
}

export const makeLiteralFoldTest = (codePoint: number): CharTest | null => {
  const variants = foldVariants(codePoint)
  if (variants.length === 1) {
    return null
  }
  return (input) =>
    variants.includes(input) ||
    (input > 127 && foldVariants(input).some((variant) => variants.includes(variant)))
}

const inRanges = (sorted: CodePointRange[], codePoint: number): boolean => {
  let lo = 0
  let hi = sorted.length - 1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (codePoint < sorted[mid][0]) {
      hi = mid - 1
    } else if (codePoint > sorted[mid][1]) {
      lo = mid + 1
    } else {
      return true
    }
  }
  return false
}

export const makeClassTest = (
  ranges: CodePointRange[],
  properties: CharTest[],
  negated: boolean,
  fold: boolean
): CharTest => {
  // Why: sorted and merged, so a class of thousands of ranges still tests in a few comparisons.
  const sorted = complement(complement(ranges))
  const hit = (codePoint: number): boolean =>
    inRanges(sorted, codePoint) || properties.some((test) => test(codePoint))
  return (codePoint) => (fold ? foldVariants(codePoint).some(hit) : hit(codePoint)) !== negated
}

const HEX_ESCAPE = /\{([0-9A-Fa-f]+)\}|[0-9A-Fa-f]{2}/y
const OCTAL_TAIL = /[0-7]{1,2}/y
const CONTROL_ESCAPES = new Map([
  ['a', 7],
  ['f', 12],
  ['n', 10],
  ['r', 13],
  ['t', 9],
  ['v', 11]
])

/** The single code point an escape stands for; `start` is just past the backslash. */
export const readEscapedCodePoint = (
  pattern: string,
  start: number
): { codePoint: number; end: number } | null => {
  const char = pattern[start]
  if (char === undefined) {
    return null
  }
  const end = start + 1
  const control = CONTROL_ESCAPES.get(char)
  if (control !== undefined) {
    return { codePoint: control, end }
  }
  if (char === 'x') {
    HEX_ESCAPE.lastIndex = end
    const hex = HEX_ESCAPE.exec(pattern)
    const codePoint = hex ? Number.parseInt(hex[1] ?? hex[0], 16) : Infinity
    return hex && codePoint <= MAX_CODE_POINT ? { codePoint, end: end + hex[0].length } : null
  }
  if (char >= '0' && char <= '7') {
    OCTAL_TAIL.lastIndex = end
    const tail = OCTAL_TAIL.exec(pattern)?.[0] ?? ''
    // \1-\7 alone is a backreference, which RE2 does not have.
    return tail || char === '0'
      ? { codePoint: Number.parseInt(char + tail, 8), end: end + tail.length }
      : null
  }
  const codePoint = char.charCodeAt(0)
  return codePoint < 128 && !/[A-Za-z0-9]/.test(char) ? { codePoint, end } : null
}
