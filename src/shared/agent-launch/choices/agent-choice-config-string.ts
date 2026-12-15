const BARE_TOML_BOOLEANS = new Set(['true', 'false'])
const TOML_SPECIAL_FLOAT = /^[+-]?(?:inf|nan)$/
const TOML_INT =
  /^(?:[+-]?(?:0|[1-9](?:_?[0-9])*)|0x[0-9a-fA-F](?:_?[0-9a-fA-F])*|0o[0-7](?:_?[0-7])*|0b[01](?:_?[01])*)$/
const TOML_FLOAT =
  /^[+-]?(?:0|[1-9](?:_?[0-9])*)(?:\.[0-9](?:_?[0-9])*(?:[eE][+-]?[0-9](?:_?[0-9])*)?|[eE][+-]?[0-9](?:_?[0-9])*)$/
const TOML_DATE_OR_TIME =
  /^(?:\d{4}-\d{2}-\d{2}(?:[Tt ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:[Zz]|[+-]\d{2}:\d{2})?)?|\d{2}:\d{2}:\d{2}(?:\.\d+)?)$/

function fallbackConfigString(value: string): string {
  return value.trim().replace(/^["']+|["']+$/g, '')
}

function isDisallowedControlChar(code: number, allowNewline: boolean): boolean {
  if (code === 0x09) {
    return false
  }
  if (allowNewline && (code === 0x0a || code === 0x0d)) {
    return false
  }
  return code < 0x20 || code === 0x7f
}

/** Checks trailing text after a parsed TOML value: only whitespace/comments are valid for a single key. */
function checkTrailingAfterValue(rest: string): 'valid' | 'multi-key' | 'invalid' {
  let i = 0
  // Same-line whitespace and optional comment.
  while (i < rest.length && (rest[i] === ' ' || rest[i] === '\t')) {
    i += 1
  }
  if (i < rest.length && rest[i] === '#') {
    while (i < rest.length && rest[i] !== '\n' && rest[i] !== '\r') {
      if (isDisallowedControlChar(rest.charCodeAt(i), false)) {
        return 'invalid'
      }
      i += 1
    }
  }
  if (i === rest.length) {
    return 'valid'
  }
  if (rest[i] !== '\n' && rest[i] !== '\r') {
    return 'invalid'
  }
  // Subsequent lines: blank/comment lines are valid; another key=value makes a multi-key document.
  while (i < rest.length) {
    if (rest[i] === ' ' || rest[i] === '\t' || rest[i] === '\n' || rest[i] === '\r') {
      i += 1
      continue
    }
    if (rest[i] === '#') {
      while (i < rest.length && rest[i] !== '\n' && rest[i] !== '\r') {
        i += 1
      }
      continue
    }
    return /^[A-Za-z0-9_-]+\s*=/.test(rest.slice(i)) ? 'multi-key' : 'invalid'
  }
  return 'valid'
}

function parseBasicString(
  input: string,
  multiline: boolean
): { value: string; endIndex: number } | null {
  let i = multiline ? 3 : 1
  if (multiline) {
    if (input[i] === '\r' && input[i + 1] === '\n') {
      i += 2
    } else if (input[i] === '\n') {
      i += 1
    }
  }
  let out = ''
  while (i < input.length) {
    const ch = input[i]
    if (multiline) {
      if (ch === '"' && input[i + 1] === '"' && input[i + 2] === '"') {
        let quotes = 3
        while (input[i + quotes] === '"' && quotes < 5) {
          quotes += 1
        }
        if (input[i + quotes] === '"') {
          return null
        }
        out += '"'.repeat(quotes - 3)
        return { value: out, endIndex: i + quotes }
      }
    } else if (ch === '"') {
      return { value: out, endIndex: i + 1 }
    }
    if (ch === '\\') {
      i += 1
      if (i >= input.length) {
        return null
      }
      const esc = input[i]
      if (multiline && (esc === ' ' || esc === '\t' || esc === '\n' || esc === '\r')) {
        let sawNewline = false
        while (
          i < input.length &&
          (input[i] === ' ' || input[i] === '\t' || input[i] === '\n' || input[i] === '\r')
        ) {
          if (input[i] === '\n' || input[i] === '\r') {
            sawNewline = true
          }
          i += 1
        }
        if (!sawNewline) {
          return null
        }
        continue
      }
      switch (esc) {
        case 'b':
          out += '\b'
          i += 1
          break
        case 't':
          out += '\t'
          i += 1
          break
        case 'n':
          out += '\n'
          i += 1
          break
        case 'f':
          out += '\f'
          i += 1
          break
        case 'r':
          out += '\r'
          i += 1
          break
        case '"':
          out += '"'
          i += 1
          break
        case '\\':
          out += '\\'
          i += 1
          break
        case 'u':
        case 'U': {
          const digits = esc === 'u' ? 4 : 8
          const hex = input.slice(i + 1, i + 1 + digits)
          if (hex.length !== digits || !/^[0-9a-fA-F]+$/.test(hex)) {
            return null
          }
          const codePoint = Number.parseInt(hex, 16)
          if (codePoint > 0x10ffff || (codePoint >= 0xd800 && codePoint <= 0xdfff)) {
            return null
          }
          out += String.fromCodePoint(codePoint)
          i += 1 + digits
          break
        }
        default:
          return null
      }
      continue
    }
    const code = input.charCodeAt(i)
    if (isDisallowedControlChar(code, multiline)) {
      return null
    }
    if (!multiline && (ch === '\n' || ch === '\r')) {
      return null
    }
    out += ch
    i += 1
  }
  return null
}

function parseLiteralString(
  input: string,
  multiline: boolean
): { value: string; endIndex: number } | null {
  let i = multiline ? 3 : 1
  if (multiline) {
    if (input[i] === '\r' && input[i + 1] === '\n') {
      i += 2
    } else if (input[i] === '\n') {
      i += 1
    }
  }
  let out = ''
  while (i < input.length) {
    const ch = input[i]
    if (multiline) {
      if (ch === "'" && input[i + 1] === "'" && input[i + 2] === "'") {
        let quotes = 3
        while (input[i + quotes] === "'" && quotes < 5) {
          quotes += 1
        }
        if (input[i + quotes] === "'") {
          return null
        }
        out += "'".repeat(quotes - 3)
        return { value: out, endIndex: i + quotes }
      }
    } else if (ch === "'") {
      return { value: out, endIndex: i + 1 }
    }
    const code = input.charCodeAt(i)
    if (isDisallowedControlChar(code, multiline)) {
      return null
    }
    if (!multiline && (ch === '\n' || ch === '\r')) {
      return null
    }
    out += ch
    i += 1
  }
  return null
}

function stripInlineComment(line: string): string {
  const hash = line.indexOf('#')
  return (hash === -1 ? line : line.slice(0, hash)).trim()
}

function isValidNonStringScalar(raw: string): boolean {
  const firstLineEnd = raw.search(/[\r\n]/)
  const head = firstLineEnd === -1 ? raw : raw.slice(0, firstLineEnd)
  const rest = firstLineEnd === -1 ? '' : raw.slice(firstLineEnd)
  const token = stripInlineComment(head)
  if (!token) {
    return false
  }
  if (
    BARE_TOML_BOOLEANS.has(token) ||
    TOML_SPECIAL_FLOAT.test(token) ||
    TOML_INT.test(token) ||
    TOML_FLOAT.test(token) ||
    TOML_DATE_OR_TIME.test(token)
  ) {
    const trailing = checkTrailingAfterValue(rest)
    return trailing === 'valid' || trailing === 'multi-key'
  }
  // Balanced TOML array or inline table literal.
  const trimmed = raw.trim()
  if (
    (trimmed.startsWith('[') && trimmed.endsWith(']')) ||
    (trimmed.startsWith('{') && trimmed.endsWith('}'))
  ) {
    return true
  }
  return false
}

/** CLI config values are TOML scalars, with invalid TOML falling back to a literal string. */
export function agentChoiceConfigString(value: string): string | undefined {
  const leading = value.replace(/^[ \t]+/, '')
  if (leading.startsWith('"')) {
    const multiline = leading.startsWith('"""')
    const parsed = parseBasicString(leading, multiline)
    if (!parsed) {
      return fallbackConfigString(value)
    }
    const trailing = checkTrailingAfterValue(leading.slice(parsed.endIndex))
    if (trailing === 'valid') {
      return parsed.value
    }
    return trailing === 'multi-key' ? undefined : fallbackConfigString(value)
  }
  if (leading.startsWith("'")) {
    const multiline = leading.startsWith("'''")
    const parsed = parseLiteralString(leading, multiline)
    if (!parsed) {
      return fallbackConfigString(value)
    }
    const trailing = checkTrailingAfterValue(leading.slice(parsed.endIndex))
    if (trailing === 'valid') {
      return parsed.value
    }
    return trailing === 'multi-key' ? undefined : fallbackConfigString(value)
  }
  if (isValidNonStringScalar(leading)) {
    return undefined
  }
  return fallbackConfigString(value)
}
