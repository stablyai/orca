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
