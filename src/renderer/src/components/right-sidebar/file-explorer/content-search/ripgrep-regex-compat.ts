// Why: ripgrep's regex engine is Unicode-aware and accepts \z/\A; JS is not, so replacement
// must translate those constructs or silently match different text.

const WORD_CLASS_BODY = '\\p{L}\\p{N}\\p{M}_'
const WORD_CLASS = `[${WORD_CLASS_BODY}]`
const NON_WORD_CLASS = `[^${WORD_CLASS_BODY}]`
const DIGIT = '\\p{Nd}'
const NON_DIGIT = '\\P{Nd}'
const SPACE = '\\p{White_Space}'
const NON_SPACE = '\\P{White_Space}'
const WORD_BOUNDARY = `(?:(?<=${WORD_CLASS})(?!${WORD_CLASS})|(?<!${WORD_CLASS})(?=${WORD_CLASS}))`
const NON_WORD_BOUNDARY = `(?:(?<=${WORD_CLASS})(?=${WORD_CLASS})|(?<!${WORD_CLASS})(?!${WORD_CLASS}))`
const SYNTAX_ESCAPES = new Set([
  '^',
  '$',
  '\\',
  '.',
  '*',
  '+',
  '?',
  '(',
  ')',
  '[',
  ']',
  '{',
  '}',
  '|',
  '/'
])

/** u-mode rejects identity escapes such as `\!`; drop them while keeping real escape sequences. */
function keepEscape(next: string, inClass: boolean): boolean {
  return /[A-Za-z0-9]/.test(next) || SYNTAX_ESCAPES.has(next) || (inClass && next === '-')
}

// Why: ripgrep's \z/\A anchors throw under the u flag, and the non-u fallback would
// then read \z as a literal z. Translate them so the JS regex keeps ripgrep's meaning.
function translateAnchors(source: string): string {
  return source
    .replace(/(^|[^\\])((?:\\\\)*)\\z/g, '$1$2$')
    .replace(/(^|[^\\])((?:\\\\)*)\\A/g, '$1$2^')
}

function translateClasses(source: string): string {
  let out = ''
  let inClass = false
  for (let i = 0; i < source.length; i++) {
    const ch = source[i]
    if (ch === '\\') {
      const next = source[i + 1]
      if (next === undefined) {
        out += ch
        continue
      }
      if (!inClass) {
        switch (next) {
          case 'w':
            out += WORD_CLASS
            break
          case 'W':
            out += NON_WORD_CLASS
            break
          case 'd':
            out += DIGIT
            break
          case 'D':
            out += NON_DIGIT
            break
          case 's':
            out += SPACE
            break
          case 'S':
            out += NON_SPACE
            break
          case 'b':
            out += WORD_BOUNDARY
            break
          case 'B':
            out += NON_WORD_BOUNDARY
            break
          default:
            out += keepEscape(next, false) ? ch + next : next
        }
      } else {
        switch (next) {
          case 'w':
            out += WORD_CLASS_BODY
            break
          case 'd':
            out += DIGIT
            break
          case 's':
            out += SPACE
            break
          case 'W':
          case 'D':
          case 'S':
            // Why: JS has no nested-negated class, so refuse rather than match different text.
            throw new Error('Unsupported ripgrep class inside a character class')
          default:
            out += keepEscape(next, true) ? ch + next : next
        }
      }
      i++
      continue
    }
    if (ch === '[' && !inClass) {
      inClass = true
    } else if (ch === ']' && inClass) {
      inClass = false
    }
    out += ch
  }
  return out
}

/** Rewrites ripgrep-only anchors and Unicode shorthand classes into equivalent JS source. */
export function translateRipgrepPattern(source: string): string {
  return translateClasses(translateAnchors(source))
}

type GroupFrame = {
  /** A nested group or alternation makes repeating this group backtrack. */
  risky: boolean
}

/** Rejects patterns whose repeated groups can backtrack catastrophically in the renderer. */
export function assertBoundedReplacePattern(source: string): void {
  const groups: GroupFrame[] = []
  let escaped = false
  let inClass = false
  let lastAtomRisky = false
  const markRisky = (): void => {
    const current = groups.at(-1)
    if (current) {
      current.risky = true
    }
  }
  for (let i = 0; i < source.length; i++) {
    const ch = source[i]
    if (escaped) {
      escaped = false
      lastAtomRisky = false
      continue
    }
    if (ch === '\\') {
      escaped = true
      continue
    }
    if (inClass) {
      if (ch === ']') {
        inClass = false
        lastAtomRisky = false
      }
      continue
    }
    if (ch === '[') {
      inClass = true
      lastAtomRisky = false
      continue
    }
    if (ch === '(') {
      groups.push({ risky: false })
      lastAtomRisky = false
      continue
    }
    if (ch === '|') {
      markRisky()
      lastAtomRisky = false
      continue
    }
    if (ch === ')') {
      const frame = groups.pop()
      lastAtomRisky = frame?.risky ?? false
      if (lastAtomRisky) {
        markRisky()
      }
      continue
    }
    if (ch === '*' || ch === '+') {
      if (lastAtomRisky) {
        throw new Error('Unsupported regex: a repeated group can backtrack excessively')
      }
      markRisky()
      lastAtomRisky = false
      continue
    }
    if (ch === '{') {
      const quantifier = /^\{(\d+)(?:,(\d*))?\}/.exec(source.slice(i))
      if (quantifier) {
        i += quantifier[0].length - 1
        if (lastAtomRisky && quantifier[2] === '') {
          throw new Error('Unsupported regex: a repeated group can backtrack excessively')
        }
        markRisky()
        lastAtomRisky = false
        continue
      }
    }
    lastAtomRisky = false
  }
}
