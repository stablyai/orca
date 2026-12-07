/**
 * Bounded, RE2-compatible regex matcher for browser extension event filters (urlMatches and
 * originAndPathMatches). Translates common RE2 syntax to JS RegExp, rejects unsafe backtracking
 * patterns and unrecognized syntax (failing closed like Chromium's RE2 matcher), and bounds
 * cached patterns with an LRU cap.
 */

export const MAX_COMPILED_PATTERNS = 256
export const MAX_PATTERN_LENGTH = 1024
const MAX_QUANTIFIER_BOUND = 100
const MAX_QUANTIFIERS = 32
const MAX_CONSECUTIVE_REPEATS = 2
const MAX_WILDCARD_REPEATS = 2
const MAX_INPUT_LENGTH = 8192

const POSIX_CLASSES: Record<string, string> = {
  alnum: '0-9A-Za-z',
  alpha: 'A-Za-z',
  ascii: '\\x00-\\x7F',
  blank: '\\t ',
  cntrl: '\\x00-\\x1F\\x7F',
  digit: '0-9',
  graph: '\\x21-\\x7E',
  lower: 'a-z',
  print: '\\x20-\\x7E',
  punct: '\\x21-\\x2F\\x3A-\\x40\\x5B-\\x60\\x7B-\\x7E',
  space: '\\t\\n\\v\\f\\r ',
  upper: 'A-Z',
  word: '0-9A-Za-z_',
  xdigit: '0-9A-Fa-f'
}

type GroupFrame = { hasQuantifier: boolean; hasAlternation: boolean }
type CompiledPattern = RegExp | 'rejected'
type TokenResult = { text: string; next: number; isAtom?: boolean }

const compiledPatterns = new Map<string, CompiledPattern>()
const UNSUPPORTED_ESCAPES = new Set(['k', 'C', 'P', 'Q', 'p'])

const parseHexBraceEscape = (body: string, start: number): TokenResult | null => {
  const close = body.indexOf('}', start)
  const hex = close === -1 ? '' : body.slice(start, close)
  if (!/^[0-9A-Fa-f]{1,4}$/.test(hex)) {
    return null
  }
  const code = Number.parseInt(hex, 16)
  const text =
    code <= 0xff
      ? `\\x${code.toString(16).padStart(2, '0')}`
      : `\\u${code.toString(16).padStart(4, '0')}`
  return { text, next: close + 1 }
}

const translateCharClass = (body: string, start: number): TokenResult | null => {
  let out = '['
  let i = start + 1
  if (body[i] === '^') {
    out += '^'
    i++
  }
  if (body[i] === ']') {
    out += '\\]'
    i++
  }
  while (i < body.length) {
    const ch = body[i]
    if (ch === ']') {
      return { text: `${out}]`, next: i + 1 }
    }
    if (ch === '\\') {
      const next = body[i + 1]
      if (next === undefined || (next !== 'k' && UNSUPPORTED_ESCAPES.has(next))) {
        return null
      }
      if (next === 'x' && body[i + 2] === '{') {
        const parsed = parseHexBraceEscape(body, i + 3)
        if (!parsed) {
          return null
        }
        out += parsed.text
        i = parsed.next
      } else {
        out += `\\${next}`
        i += 2
      }
      continue
    }
    if (ch === '[' && body[i + 1] === ':') {
      const end = body.indexOf(':]', i + 2)
      if (end !== -1) {
        const mapped = POSIX_CLASSES[body.slice(i + 2, end)]
        if (!mapped) {
          return null
        }
        out += mapped
        i = end + 2
        continue
      }
    }
    out += ch
    i++
  }
  return null
}

const parseGroupOpen = (body: string, index: number): TokenResult | null => {
  if (body[index + 1] !== '?') {
    return { text: '(', next: index + 1 }
  }
  if (body[index + 2] === ':') {
    return { text: '(?:', next: index + 3 }
  }
  const isP = body[index + 2] === 'P' && body[index + 3] === '<'
  const isNamed = body[index + 2] === '<' && body[index + 3] !== '=' && body[index + 3] !== '!'
  const nameStart = isP ? index + 4 : isNamed ? index + 3 : -1
  const end = nameStart === -1 ? -1 : body.indexOf('>', nameStart)
  const name = end === -1 ? '' : body.slice(nameStart, end)
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) ? { text: `(?<${name}>`, next: end + 1 } : null
}

const parseEscape = (
  body: string,
  index: number,
  multiline: boolean
): (TokenResult & { isAtom: boolean }) | null => {
  const next = body[index + 1]
  if (next === undefined || (next >= '1' && next <= '9') || UNSUPPORTED_ESCAPES.has(next)) {
    return null
  }
  if (next === 'A' || next === 'z') {
    return multiline ? null : { text: next === 'A' ? '^' : '$', next: index + 2, isAtom: false }
  }
  if (next === 'x' && body[index + 2] === '{') {
    const parsed = parseHexBraceEscape(body, index + 3)
    return parsed ? { ...parsed, isAtom: true } : null
  }
  return { text: `\\${next}`, next: index + 2, isAtom: next !== 'b' && next !== 'B' }
}

const parseQuantifier = (
  body: string,
  index: number
): { text: string; next: number; repeating: boolean } | null => {
  const ch = body[index]
  let end = index + 1
  let repeating = ch === '*' || ch === '+'
  if (ch === '{') {
    const match = /^\{(\d+)(?:,(\d*))?\}/.exec(body.slice(index))
    if (!match) {
      return null
    }
    const min = Number(match[1])
    const max = match[2] === undefined ? min : match[2] === '' ? Infinity : Number(match[2])
    if (
      min > MAX_QUANTIFIER_BOUND ||
      (Number.isFinite(max) && max > MAX_QUANTIFIER_BOUND) ||
      max < min
    ) {
      return { text: '', next: -1, repeating: true }
    }
    end = index + match[0].length
    repeating = max > 1
  } else if (ch !== '*' && ch !== '+' && ch !== '?') {
    return null
  }
  if (body[end] === '?') {
    end++
  }
  return { text: body.slice(index, end), next: end, repeating }
}

const translateAndValidate = (pattern: string): { source: string; flags: string } | null => {
  if (pattern.length > MAX_PATTERN_LENGTH) {
    return null
  }
  const flagMatch = /^\(\?([ims]+)\)/.exec(pattern)
  const flags = flagMatch ? flagMatch[1] : ''
  const body = flagMatch ? pattern.slice(flagMatch[0].length) : pattern
  const multiline = flags.includes('m')
  const groups: GroupFrame[] = [{ hasQuantifier: false, hasAlternation: false }]
  const state = {
    hasAtom: false,
    lastAtomGroup: null as GroupFrame | null,
    lastAtomQuantified: false,
    lastAtomRepeating: false,
    lastAtomWildcard: false,
    consecutiveRepeats: 0,
    wildcardRepeats: 0
  }
  let out = ''
  let quantifierCount = 0

  const setAtom = (atom: boolean, group: GroupFrame | null = null, wildcard = false): void => {
    if (!atom || !state.lastAtomRepeating) {
      state.consecutiveRepeats = 0
    }
    state.hasAtom = atom
    state.lastAtomGroup = group
    state.lastAtomQuantified = false
    state.lastAtomRepeating = false
    state.lastAtomWildcard = wildcard
  }

  for (let i = 0; i < body.length;) {
    const ch = body[i]
    if (ch === '\\' || ch === '[' || ch === '(') {
      const parsed =
        ch === '\\'
          ? parseEscape(body, i, multiline)
          : ch === '['
            ? translateCharClass(body, i)
            : parseGroupOpen(body, i)
      if (!parsed) {
        return null
      }
      out += parsed.text
      i = parsed.next
      if (ch === '(') {
        groups.push({ hasQuantifier: false, hasAlternation: false })
        setAtom(false)
      } else {
        setAtom(parsed.isAtom ?? true)
      }
      continue
    }
    if (ch === ')') {
      const closed = groups.length > 1 ? groups.pop() : undefined
      const parent = groups.at(-1)
      if (!closed || !parent) {
        return null
      }
      if (closed.hasQuantifier) {
        parent.hasQuantifier = true
      }
      if (closed.hasAlternation) {
        parent.hasAlternation = true
      }
      out += ')'
      i++
      setAtom(true, closed)
      continue
    }
    if (ch === '|') {
      const current = groups.at(-1)
      if (current) {
        current.hasAlternation = true
      }
      out += '|'
      i++
      setAtom(false)
      continue
    }
    const quant = parseQuantifier(body, i)
    if (quant) {
      const unsafeGroup =
        quant.repeating &&
        state.lastAtomGroup !== null &&
        (state.lastAtomGroup.hasQuantifier || state.lastAtomGroup.hasAlternation)
      if (
        quant.next === -1 ||
        !state.hasAtom ||
        state.lastAtomQuantified ||
        unsafeGroup ||
        ++quantifierCount > MAX_QUANTIFIERS
      ) {
        return null
      }
      if (quant.repeating) {
        if (
          ++state.consecutiveRepeats > MAX_CONSECUTIVE_REPEATS ||
          (state.lastAtomWildcard && ++state.wildcardRepeats > MAX_WILDCARD_REPEATS)
        ) {
          return null
        }
      } else {
        state.consecutiveRepeats = 0
      }
      const current = groups.at(-1)
      if (current) {
        current.hasQuantifier = true
      }
      state.lastAtomQuantified = true
      state.lastAtomRepeating = quant.repeating
      out += quant.text
      i = quant.next
      continue
    }
    out += ch
    i++
    setAtom(ch !== '^' && ch !== '$', null, ch === '.')
  }

  return groups.length === 1 ? { source: out, flags } : null
}

const compilePattern = (pattern: string): CompiledPattern => {
  const translated = translateAndValidate(pattern)
  if (!translated) {
    return 'rejected'
  }
  try {
    return new RegExp(translated.source, translated.flags)
  } catch {
    return 'rejected'
  }
}

export const matchesBrowserExtensionFilterPattern = (pattern: string, input: string): boolean => {
  if (pattern.length > MAX_PATTERN_LENGTH || input.length > MAX_INPUT_LENGTH) {
    return false
  }
  let compiled = compiledPatterns.get(pattern)
  if (compiled !== undefined) {
    compiledPatterns.delete(pattern)
    compiledPatterns.set(pattern, compiled)
  } else {
    compiled = compilePattern(pattern)
    if (compiledPatterns.size >= MAX_COMPILED_PATTERNS) {
      const oldest = compiledPatterns.keys().next().value
      if (oldest !== undefined) {
        compiledPatterns.delete(oldest)
      }
    }
    compiledPatterns.set(pattern, compiled)
  }
  return compiled === 'rejected' ? false : compiled.test(input)
}

/** Test-only inspection of the bounded pattern cache size. */
export const getCompiledFilterPatternCount = (): number => compiledPatterns.size

/** Test-only reset of the bounded pattern cache. */
export const clearCompiledFilterPatterns = (): void => {
  compiledPatterns.clear()
}
