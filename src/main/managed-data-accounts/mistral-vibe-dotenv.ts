// Python str.isspace includes Unicode White_Space and the four information separators.
const SPACE = String.raw`\p{White_Space}\u001c-\u001f`
const INLINE_SPACE = String.raw`\t\v\f \u001c-\u001f\u0085\p{Z}`
const MULTILINE_WHITESPACE = new RegExp(`[${SPACE}]*`, 'uy')
const WHITESPACE = new RegExp(`[${INLINE_SPACE}]*`, 'uy')
const EXPORT = new RegExp(`(?:export[${INLINE_SPACE}]+)?`, 'uy')
const SINGLE_QUOTED_KEY = /'([^']+)'/uy
const UNQUOTED_KEY = new RegExp(`([^=#${SPACE}]+)`, 'uy')
const EQUAL_SIGN = new RegExp(`(=[${INLINE_SPACE}]*)`, 'uy')
const SINGLE_QUOTED_VALUE = /'((?:\\'|[^'])*)'/uy
const DOUBLE_QUOTED_VALUE = /"((?:\\"|[^"])*)"/uy
const UNQUOTED_VALUE = /([^\r\n]*)/uy
const COMMENT = new RegExp(`(?:[${INLINE_SPACE}]*#[^\\r\\n]*)?`, 'uy')
const END_OF_LINE = new RegExp(`[${INLINE_SPACE}]*(?:\\r\\n|\\n|\\r|$)`, 'uy')
const REST_OF_LINE = /[^\r\n]*(?:\r|\n|\r\n)?/uy
const INLINE_COMMENT = new RegExp(`[${SPACE}]#`, 'u')
const SPACE_CHAR = new RegExp(`[${SPACE}]`, 'u')
const UNSAFE_UNQUOTED_VALUE = new RegExp(`^[${SPACE}'"]|[${SPACE}]#`, 'u')
const SINGLE_QUOTE_ESCAPES = /\\[\\']/gu
const DOUBLE_QUOTE_ESCAPES = /\\[\\'"abfnrtv]/gu
const ESCAPED: Record<string, string> = {
  a: '\x07',
  b: '\b',
  f: '\f',
  n: '\n',
  r: '\r',
  t: '\t',
  v: '\v'
}

class Reader {
  position = 0
  constructor(readonly text: string) {}

  read(pattern: RegExp): string[] {
    pattern.lastIndex = this.position
    const match = pattern.exec(this.text)
    if (!match) {
      throw new SyntaxError('Invalid dotenv binding')
    }
    this.position += match[0].length
    return match.slice(1)
  }
}

function decode(value: string, escapes: RegExp): string {
  return value.replace(escapes, (escape) => ESCAPED[escape[1]] ?? escape[1])
}

function readValue(reader: Reader): string {
  const next = reader.text[reader.position]
  if (next === "'") {
    return decode(reader.read(SINGLE_QUOTED_VALUE)[0], SINGLE_QUOTE_ESCAPES)
  }
  if (next === '"') {
    return decode(reader.read(DOUBLE_QUOTED_VALUE)[0], DOUBLE_QUOTE_ESCAPES)
  }
  if (next === undefined || next === '\n' || next === '\r') {
    return ''
  }
  const raw = reader.read(UNQUOTED_VALUE)[0]
  const comment = raw.search(INLINE_COMMENT)
  let end = comment === -1 ? raw.length : comment
  while (end && SPACE_CHAR.test(raw[end - 1])) {
    end--
  }
  return raw.slice(0, end)
}

/** Raw (pre-interpolation) values; later bindings win and a bare key maps to null. */
export function parseVibeDotenv(text: string): Map<string, string | null> {
  const values = new Map<string, string | null>()
  const reader = new Reader(text)
  while (reader.position < text.length) {
    try {
      reader.read(MULTILINE_WHITESPACE)
      if (reader.position >= text.length) {
        break
      }
      reader.read(EXPORT)
      if (reader.text[reader.position] === '#') {
        reader.read(COMMENT)
        reader.read(END_OF_LINE)
        continue
      }
      const key =
        reader.text[reader.position] === "'"
          ? reader.read(SINGLE_QUOTED_KEY)[0]
          : reader.read(UNQUOTED_KEY)[0]
      reader.read(WHITESPACE)
      let value: string | null = null
      if (reader.text[reader.position] === '=') {
        reader.read(EQUAL_SIGN)
        value = readValue(reader)
      }
      reader.read(COMMENT)
      reader.read(END_OF_LINE)
      values.set(key, value)
    } catch {
      // python-dotenv skips the rest of the line from where the binding failed.
      reader.read(REST_OF_LINE)
    }
  }
  return values
}

export function hasVibeDotenvInterpolation(value: string): boolean {
  // Nested openers in a name share its next colon or closing brace.
  for (const match of value.matchAll(/\$\{[^}:]*/gu)) {
    const end = match.index + match[0].length
    if (value[end] === '}') {
      return true
    }
    if (value.startsWith(':-', end)) {
      return value.includes('}', end + 2)
    }
  }
  return false
}

/** Returns null when python-dotenv could not read the value back unchanged. */
export function serializeVibeDotenvValue(value: string): string | null {
  const control = [...value].some((char) => {
    const code = char.codePointAt(0)!
    return code < 0x20 || code === 0x7f || code === 0x2028 || code === 0x2029
  })
  if (control || hasVibeDotenvInterpolation(value)) {
    return null
  }
  if (value.endsWith('\\')) {
    // A final backslash can escape a closing quote and consume the next binding.
    return UNSAFE_UNQUOTED_VALUE.test(value) ? null : value
  }
  return `'${value.replace(/[\\']/gu, (char) => `\\${char}`)}'`
}
