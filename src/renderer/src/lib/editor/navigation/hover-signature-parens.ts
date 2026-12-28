import type { LanguageFamilyId } from './language-grammar-registry'

const SLASH_COMMENT = String.raw`\/\/.*|\/\*[\s\S]*?(?:\*\/|$)`
// `#[` opens a PHP attribute.
const HASH_COMMENT = String.raw`(?<=^|[\s,(])#(?!\[).*`
// Java text blocks, C# raw strings and Python triple-quoted strings.
const TRIPLE_DOUBLE_QUOTED = String.raw`"""(?:\\[\s\S]|[^\\])*?(?:"""|\\?$)`
const TRIPLE_SINGLE_QUOTED = String.raw`'''(?:\\[\s\S]|[^\\])*?(?:'''|\\?$)`
const DOUBLE_QUOTED = String.raw`"(?:\\[\s\S]|[^"\\\n])*(?:"|\\$)`
const SINGLE_QUOTED = String.raw`'(?:\\[\s\S]|[^'\\\n])*(?:'|\\$)`
// One character only, so Rust lifetimes (`&'a str`) and C++ digit separators (`1'000`) stay code.
const CHARACTER = String.raw`'(?:\\.[^'\n]*|[^'\\\n])'`
const TEMPLATE = '`(?:\\\\[\\s\\S]|[^`\\\\])*(?:`|\\\\?$)'
const GO_RAW_STRING = '`[^`]*(?:`|$)'
// A `/` starts a regex only where an expression can start; elsewhere it divides.
const REGEX_LITERAL = String.raw`(?<=[=(,:[!&|?{;>]\s*)\/(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\[\n])+\/`

const characterLanguage = new RegExp(`${SLASH_COMMENT}|${DOUBLE_QUOTED}|${CHARACTER}`, 'g')
const textBlockLanguage = new RegExp(
  `${SLASH_COMMENT}|${TRIPLE_DOUBLE_QUOTED}|${DOUBLE_QUOTED}|${CHARACTER}`,
  'g'
)
const hashLanguage = new RegExp(`${HASH_COMMENT}|${DOUBLE_QUOTED}|${SINGLE_QUOTED}`, 'g')

const NON_CODE: Record<LanguageFamilyId, RegExp> = {
  ecmascript: new RegExp(
    `${SLASH_COMMENT}|${DOUBLE_QUOTED}|${SINGLE_QUOTED}|${TEMPLATE}|${REGEX_LITERAL}`,
    'g'
  ),
  go: new RegExp(`${SLASH_COMMENT}|${DOUBLE_QUOTED}|${CHARACTER}|${GO_RAW_STRING}`, 'g'),
  rust: characterLanguage,
  java: textBlockLanguage,
  cpp: characterLanguage,
  csharp: textBlockLanguage,
  python: new RegExp(
    `${HASH_COMMENT}|${TRIPLE_DOUBLE_QUOTED}|${TRIPLE_SINGLE_QUOTED}|${DOUBLE_QUOTED}|${SINGLE_QUOTED}`,
    'g'
  ),
  ruby: hashLanguage,
  bash: hashLanguage,
  php: new RegExp(`${SLASH_COMMENT}|${HASH_COMMENT}|${DOUBLE_QUOTED}|${SINGLE_QUOTED}`, 'g')
}

const GENERIC_ARGUMENTS = /<(?:[^<>]|<[^<>]*>)*>/g
const FUNCTION_VALUE = /(?:=|\bexport\s+default\b)\s*(?:async\b\s*)?(?:function\b[\s*\w$]*)?$/
// Text before a parenthesis that holds a value, call arguments, base classes or a macro body.
const NOT_PARAMETERS =
  /[={]|(?<!:):(?!:)|^\s*(?:class|#\s*define)\b|\bextends\b|\bexport\s+default\b/

/** Drops strings, comments and regex literals. */
export function stripNonCode(text: string, family: LanguageFamilyId): string {
  return text.replace(NON_CODE[family], '')
}

/** Counts parentheses still open after `signature`, ignoring those in strings, comments and regex literals. */
export function countOpenParens(signature: string, family: LanguageFamilyId): number {
  let open = 0
  for (const paren of stripNonCode(signature, family).match(/[()]/g) ?? []) {
    open = paren === '(' ? open + 1 : Math.max(0, open - 1)
  }
  return open
}

function stripTrailingGenericArguments(prefix: string): string {
  const trimmed = prefix.trimEnd()
  if (!trimmed.endsWith('>') || trimmed.endsWith('=>')) {
    return prefix
  }
  let depth = 1
  for (let i = trimmed.length - 2; i >= 0; i--) {
    if (trimmed[i] === '>' && trimmed[i - 1] !== '=') {
      depth += 1
    } else if (trimmed[i] === '<') {
      depth -= 1
      if (depth === 0) {
        return prefix.slice(0, i)
      }
    }
  }
  return prefix
}

/** Returns the end offset of the parameters left open on the first line of `declaration`, or 0 when there are none. */
export function findParameterListEnd(declaration: string, family: LanguageFamilyId): number {
  const firstLineEnd = declaration.indexOf('\n')
  if (firstLineEnd === -1) {
    return 0
  }
  const code = declaration.replace(NON_CODE[family], (text) => ' '.repeat(text.length))
  let depth = 0
  let start = 0
  let end = 0
  for (const { 0: paren, index } of code.matchAll(/[()]/g)) {
    if (index > firstLineEnd && depth === 0) {
      break
    }
    if (paren === '(') {
      if (depth === 0) {
        start = index
        end = code.length
      }
      depth += 1
    } else if (depth > 0) {
      depth -= 1
      if (depth === 0) {
        end = index + 1
      }
    }
  }
  if (end <= firstLineEnd) {
    return 0
  }
  const prefix = code.slice(0, start)
  const withoutTrailingGenerics =
    family === 'ecmascript' ? stripTrailingGenericArguments(prefix) : prefix
  const beforeParameters = withoutTrailingGenerics.replace(GENERIC_ARGUMENTS, '')
  const isParameterList =
    family === 'ecmascript' && FUNCTION_VALUE.test(beforeParameters)
      ? /^\s*(?:=>|:|\{)/.test(code.slice(end))
      : !NOT_PARAMETERS.test(beforeParameters)
  return isParameterList ? end : 0
}
