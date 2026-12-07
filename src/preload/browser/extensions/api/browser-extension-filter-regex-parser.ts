/**
 * Parses the RE2 syntax Chromium accepts for urlMatches / originAndPathMatches into an AST.
 * Throws on anything RE2 rejects (backreferences, lookarounds, possessive repeats) or that is
 * not handled here (`\C`), so the caller fails closed.
 */

import {
  makeClassTest,
  makeLiteralFoldTest,
  perlClassRanges,
  posixClassRanges,
  readEscapedCodePoint,
  unicodePropertyTest,
  type CharTest,
  type CodePointRange
} from './browser-extension-filter-regex-classes'
import type { FilterRegexAssertion, FilterRegexNode } from './browser-extension-filter-regex-ast'

// RE2's own limits.
const MAX_REPEAT = 1000
const MAX_GROUP_DEPTH = 200

const PROPERTY_TEST_COST = 4

const REPEAT = /\{(\d+)(?:,(\d*))?\}/y
const GROUP_NAME = /[A-Za-z_][A-Za-z0-9_]*>/y
const ESCAPED_ASSERTIONS = new Map<string, FilterRegexAssertion>([
  ['A', 'textStart'],
  ['z', 'textEnd'],
  ['b', 'wordBoundary'],
  ['B', 'notWordBoundary']
])
const EMPTY: FilterRegexNode = { kind: 'empty' }

const fail = (): never => {
  throw new SyntaxError('Unsupported filter regex')
}

export const parseFilterRegex = (pattern: string): FilterRegexNode => {
  let pos = 0
  let depth = 0
  let flags = { fold: false, multiline: false, dotAll: false }

  const matchAt = (regex: RegExp): RegExpExecArray | null => {
    regex.lastIndex = pos
    return regex.exec(pattern)
  }
  const takeCodePoint = (): number => {
    const codePoint = pattern.codePointAt(pos) ?? fail()
    pos += codePoint > 0xffff ? 2 : 1
    return codePoint
  }
  const literal = (codePoint: number): FilterRegexNode => {
    const test = flags.fold ? makeLiteralFoldTest(codePoint) : null
    return test ? { kind: 'test', test } : { kind: 'literal', codePoint }
  }

  const classNode = (
    ranges: CodePointRange[],
    properties: CharTest[],
    negated: boolean
  ): FilterRegexNode => ({
    kind: 'test',
    test: makeClassTest(ranges, properties, negated, flags.fold),
    // Why: a \p lookup costs several range checks, and the match budget counts work.
    cost: 1 + properties.length * PROPERTY_TEST_COST
  })

  const parseEscapedCodePoint = (): number => {
    const escaped = readEscapedCodePoint(pattern, pos) ?? fail()
    pos = escaped.end
    return escaped.codePoint
  }

  /** After a backslash: `\d`-style and `\p` classes, or null when it is not one. */
  const parseClassEscape = (): { ranges: CodePointRange[]; properties: CharTest[] } | null => {
    const letter = pattern[pos] ?? fail()
    const ranges = perlClassRanges(letter)
    if (ranges) {
      pos++
      return { ranges, properties: [] }
    }
    if (letter !== 'p' && letter !== 'P') {
      return null
    }
    pos++
    let name = pattern[pos] ?? fail()
    if (name === '{') {
      const end = pattern.indexOf('}', pos)
      name = end === -1 ? fail() : pattern.slice(pos + 1, end)
      pos = end + 1
    } else {
      pos++
    }
    return { ranges: [], properties: [unicodePropertyTest(name, letter === 'P') ?? fail()] }
  }

  const parseClass = (): FilterRegexNode => {
    pos++
    const negated = pattern[pos] === '^'
    if (negated) {
      pos++
    }
    const ranges: CodePointRange[] = []
    const properties: CharTest[] = []
    for (let first = true; ; first = false) {
      const char = pattern[pos] ?? fail()
      if (char === ']' && !first) {
        pos++
        break
      }
      const posixEnd = pattern.startsWith('[:', pos) ? pattern.indexOf(':]', pos + 2) : -1
      if (posixEnd !== -1) {
        ranges.push(...(posixClassRanges(pattern.slice(pos + 2, posixEnd)) ?? fail()))
        pos = posixEnd + 2
        continue
      }
      if (char === '\\') {
        pos++
        const escaped = parseClassEscape()
        if (escaped) {
          ranges.push(...escaped.ranges)
          properties.push(...escaped.properties)
          continue
        }
      }
      const lo = char === '\\' ? parseEscapedCodePoint() : takeCodePoint()
      let hi = lo
      if (pattern[pos] === '-' && pos + 1 < pattern.length && pattern[pos + 1] !== ']') {
        pos++
        if (pattern[pos] === '\\') {
          pos++
          hi = parseEscapedCodePoint()
        } else {
          hi = takeCodePoint()
        }
        if (hi < lo) {
          fail()
        }
      }
      ranges.push([lo, hi])
    }
    return classNode(ranges, properties, negated)
  }

  /** After `(?`: flags for the rest of the group (`(?i)`) or for a new group (`(?i:`). */
  const parseFlags = (): ')' | ':' => {
    const next = { ...flags }
    let enable = true
    let sawFlag = false
    for (;;) {
      const char = pattern[pos++]
      if (char === ':' || char === ')') {
        if (!enable && !sawFlag) {
          fail()
        }
        flags = next
        return char
      }
      if (char === '-') {
        if (!enable) {
          fail()
        }
        enable = false
        sawFlag = false
        continue
      }
      if (char === 'i') {
        next.fold = enable
      } else if (char === 'm') {
        next.multiline = enable
      } else if (char === 's') {
        next.dotAll = enable
      } else if (char !== 'U') {
        // Covers lookarounds; U (ungreedy) cannot change whether a match exists.
        fail()
      }
      sawFlag = true
    }
  }

  const parseGroup = (): FilterRegexNode => {
    pos++
    if (++depth > MAX_GROUP_DEPTH) {
      fail()
    }
    const outerFlags = flags
    if (pattern[pos] === '?') {
      pos++
      const named = pattern.startsWith('P<', pos) ? 2 : pattern[pos] === '<' ? 1 : 0
      if (named) {
        pos += named
        pos += (matchAt(GROUP_NAME) ?? fail())[0].length
      } else if (parseFlags() === ')') {
        depth--
        return EMPTY
      }
    }
    const body = parseAlternate()
    if (pattern[pos++] !== ')') {
      fail()
    }
    depth--
    flags = outerFlags
    return { kind: 'concat', nodes: [body] }
  }

  const parseAtom = (): FilterRegexNode => {
    const char = pattern[pos]
    if (char === '(') {
      return parseGroup()
    }
    if (char === '[') {
      return parseClass()
    }
    if (char === '*' || char === '+' || char === '?' || (char === '{' && matchAt(REPEAT))) {
      return fail()
    }
    if (char === '.') {
      pos++
      const dotAll = flags.dotAll
      return { kind: 'test', test: (codePoint) => dotAll || codePoint !== 10 }
    }
    if (char === '^' || char === '$') {
      pos++
      const where = char === '^' ? 'Start' : 'End'
      return { kind: 'assert', assertion: `${flags.multiline ? 'line' : 'text'}${where}` }
    }
    if (char !== '\\') {
      return literal(takeCodePoint())
    }
    pos++
    const escaped = pattern[pos] ?? fail()
    const assertion = ESCAPED_ASSERTIONS.get(escaped)
    if (assertion || escaped === 'E') {
      pos++
      return assertion ? { kind: 'assert', assertion } : EMPTY
    }
    const classEscape = parseClassEscape()
    return classEscape
      ? classNode(classEscape.ranges, classEscape.properties, false)
      : literal(parseEscapedCodePoint())
  }

  const parseQuantifier = (): { min: number; max: number } | null => {
    const char = pattern[pos]
    let min = 0
    let max = Infinity
    if (char === '{') {
      const repeat = matchAt(REPEAT)
      if (!repeat) {
        return null
      }
      min = Number(repeat[1])
      max = repeat[2] === undefined ? min : repeat[2] === '' ? Infinity : Number(repeat[2])
      if (min > MAX_REPEAT || (max !== Infinity && max > MAX_REPEAT) || max < min) {
        fail()
      }
      pos += repeat[0].length
    } else if (char === '+') {
      min = 1
      pos++
    } else if (char === '?') {
      max = 1
      pos++
    } else if (char === '*') {
      pos++
    } else {
      return null
    }
    // Lazy marker: irrelevant to whether a match exists.
    if (pattern[pos] === '?') {
      pos++
    }
    return { min, max }
  }

  const quantified = (atom: FilterRegexNode): FilterRegexNode => {
    const quantifier = parseQuantifier()
    if (!quantifier) {
      return atom
    }
    // RE2 rejects a repeat of nothing and stacked repeats such as `a**` and `a*+`.
    if (atom.kind === 'empty' || parseQuantifier()) {
      fail()
    }
    return { kind: 'repeat', node: atom, ...quantifier }
  }

  const parseConcat = (): FilterRegexNode => {
    const nodes: FilterRegexNode[] = []
    while (pos < pattern.length && pattern[pos] !== '|' && pattern[pos] !== ')') {
      if (!pattern.startsWith('\\Q', pos)) {
        nodes.push(quantified(parseAtom()))
        continue
      }
      const end = pattern.indexOf('\\E', pos + 2)
      const quoted = Array.from(pattern.slice(pos + 2, end === -1 ? undefined : end))
      pos = end === -1 ? pattern.length : end + 2
      const last = quoted.pop()
      for (const char of quoted) {
        nodes.push(literal(char.codePointAt(0) ?? 0))
      }
      if (last !== undefined) {
        nodes.push(quantified(literal(last.codePointAt(0) ?? 0)))
      }
    }
    return { kind: 'concat', nodes }
  }

  function parseAlternate(): FilterRegexNode {
    const branches = [parseConcat()]
    while (pattern[pos] === '|') {
      pos++
      branches.push(parseConcat())
    }
    return branches.length === 1 ? branches[0] : { kind: 'alternate', nodes: branches }
  }

  const root = parseAlternate()
  // Only an unmatched ')' stops the top level early.
  return pos === pattern.length ? root : fail()
}
