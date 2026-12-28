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

const GENERIC_ANGLE_FAMILIES: ReadonlySet<LanguageFamilyId> = new Set([
  'ecmascript',
  'rust',
  'java',
  'cpp',
  'csharp'
])

const GENERIC_ARGUMENTS = /<(?:[^<>]|<[^<>]*>)*>/g
const FUNCTION_VALUE = /(?:=|\bexport\s+default\b)\s*(?:async\b\s*)?(?:function\b[\s*\w$]*)?$/
// Object/interface properties can also assign a generic arrow or function type directly after `:`.
const GENERIC_FUNCTION_VALUE =
  /(?:[=:]|\bexport\s+default\b)\s*(?:async\b\s*)?(?:function\b[\s*\w$]*)?$/
// Text before a parenthesis that holds a value, call arguments, base classes or a macro body.
const NOT_PARAMETERS =
  /[={]|(?<!:):(?!:)|^\s*(?:class|#\s*define)\b|\bextends\b|\bexport\s+default\b/
// Text before `<` that belongs to an expression, call or directive rather than a generic header.
const NOT_GENERIC_HEADER = /[={;]|^\s*(?:return|#\s*define)\b|\b(?:new|export\s+default)\b/
const TYPE_ALIAS_PREFIX = /^\s*(?:(?:export|declare|pub(?:\([^)]*\))?)\s+)*(?:type|using)\b/
const SINGLE_COLON = /(?<!:):(?!:)/

type SignatureHeaderBounds = {
  genericListEnd: number
  parameterListEnd: number
}

/** Drops strings, comments and regex literals. */
export function stripNonCode(text: string, family: LanguageFamilyId): string {
  return text.replace(NON_CODE[family], '')
}

/** Blanks out strings, comments and regex literals, keeping every offset. */
export function blankNonCode(text: string, family: LanguageFamilyId): string {
  return text.replace(NON_CODE[family], (match) => ' '.repeat(match.length))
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
  if (!trimmed.endsWith('>') || trimmed.endsWith('=>') || trimmed.endsWith('->')) {
    return prefix
  }
  let depth = 1
  for (let i = trimmed.length - 2; i >= 0; i--) {
    if (trimmed[i] === '>' && trimmed[i - 1] !== '=' && trimmed[i - 1] !== '-') {
      depth += 1
    } else if (trimmed[i] === '<' && trimmed[i + 1] !== '=') {
      depth -= 1
      if (depth === 0) {
        return prefix.slice(0, i)
      }
    }
  }
  return prefix
}

function findMultilineGenericList(
  code: string,
  firstLineEnd: number
): { start: number; end: number } | null {
  const firstAngle = code.indexOf('<')
  if (firstAngle === -1 || firstAngle > firstLineEnd) {
    return null
  }
  let parenDepth = 0
  let angleDepth = 0
  let start = 0
  let end = 0

  for (let i = 0; i < code.length; i += 1) {
    if (angleDepth === 0 && i > firstLineEnd) {
      break
    }
    const ch = code[i]
    if (angleDepth === 0) {
      if (ch === '(') {
        parenDepth += 1
      } else if (ch === ')' && parenDepth > 0) {
        parenDepth -= 1
      } else if (
        ch === '<' &&
        parenDepth === 0 &&
        code[i + 1] !== '=' &&
        code[i + 1] !== '<' &&
        code[i - 1] !== '<'
      ) {
        start = i
        angleDepth = 1
        end = 0
      }
      continue
    }
    if (ch === '<' && code[i + 1] !== '=') {
      angleDepth += 1
    } else if (ch === '>' && code[i - 1] !== '=' && code[i - 1] !== '-') {
      angleDepth -= 1
      if (angleDepth === 0) {
        end = i + 1
        if (end > firstLineEnd) {
          break
        }
      }
    }
  }

  if (angleDepth !== 0 || end <= firstLineEnd || code[end - 2] === '/') {
    return null
  }
  return { start, end }
}

function scanParentheses(
  code: string,
  searchStart: number,
  openLimit: number,
  stopAfterFirst: boolean
): { start: number; end: number } | null {
  const firstParen = code.indexOf('(', searchStart)
  if (firstParen === -1 || firstParen > openLimit) {
    return null
  }
  let depth = 0
  let start = 0
  let end = 0

  for (let i = firstParen; i < code.length; i += 1) {
    if (i > openLimit && depth === 0) {
      break
    }
    const ch = code[i]
    if (ch === '(') {
      if (depth === 0) {
        start = i
        end = code.length
      }
      depth += 1
    } else if (ch === ')' && depth > 0) {
      depth -= 1
      if (depth === 0) {
        end = i + 1
        if (stopAfterFirst) {
          break
        }
      }
    }
  }

  return end > searchStart ? { start, end } : null
}

function isParameterListPrefix(
  beforeParameters: string,
  afterParameters: string,
  family: LanguageFamilyId
): boolean {
  const withoutTrailingGenerics = GENERIC_ANGLE_FAMILIES.has(family)
    ? stripTrailingGenericArguments(beforeParameters)
    : beforeParameters
  const cleaned = withoutTrailingGenerics.replace(GENERIC_ARGUMENTS, '')
  return family === 'ecmascript' && FUNCTION_VALUE.test(cleaned)
    ? /^\s*(?:=>|:|\{)/.test(afterParameters)
    : !NOT_PARAMETERS.test(cleaned)
}

/** Returns end offsets for a multiline `<...>` generic list and parameter list opened by `declaration`. */
export function findSignatureHeaderBounds(
  declaration: string,
  family: LanguageFamilyId
): SignatureHeaderBounds {
  const firstLineEnd = declaration.indexOf('\n')
  if (firstLineEnd === -1) {
    return { genericListEnd: 0, parameterListEnd: 0 }
  }
  const code = blankNonCode(declaration, family)

  if (GENERIC_ANGLE_FAMILIES.has(family)) {
    const generic = findMultilineGenericList(code, firstLineEnd)
    if (generic) {
      const genericPrefix = code.slice(0, generic.start)
      const genericLineBreak = code.indexOf('\n', generic.end)
      const genericLineEnd = genericLineBreak === -1 ? code.length : genericLineBreak
      const parens = scanParentheses(code, generic.end, genericLineEnd, true)

      if (family === 'ecmascript' && GENERIC_FUNCTION_VALUE.test(genericPrefix)) {
        const isGenericFunctionValue =
          parens !== null &&
          code.slice(generic.end, parens.start).trim() === '' &&
          /^\s*(?:=>|:|\{)/.test(code.slice(parens.end))
        return isGenericFunctionValue
          ? { genericListEnd: generic.end, parameterListEnd: parens.end }
          : { genericListEnd: 0, parameterListEnd: 0 }
      }

      const hasForbiddenHeaderToken = TYPE_ALIAS_PREFIX.test(genericPrefix)
        ? /[{;]/.test(genericPrefix)
        : NOT_GENERIC_HEADER.test(genericPrefix)
      const validGenericHeader =
        !hasForbiddenHeaderToken &&
        (!SINGLE_COLON.test(genericPrefix) || /[A-Za-z0-9_$]$/.test(genericPrefix))
      if (!validGenericHeader) {
        return { genericListEnd: 0, parameterListEnd: 0 }
      }

      if (parens) {
        const beforeParameters = genericPrefix + code.slice(generic.end, parens.start)
        if (isParameterListPrefix(beforeParameters, code.slice(parens.end), family)) {
          return { genericListEnd: generic.end, parameterListEnd: parens.end }
        }
      }
      return { genericListEnd: generic.end, parameterListEnd: 0 }
    }
  }

  const parens = scanParentheses(code, 0, firstLineEnd, false)
  if (!parens || parens.end <= firstLineEnd) {
    return { genericListEnd: 0, parameterListEnd: 0 }
  }
  return isParameterListPrefix(code.slice(0, parens.start), code.slice(parens.end), family)
    ? { genericListEnd: 0, parameterListEnd: parens.end }
    : { genericListEnd: 0, parameterListEnd: 0 }
}
