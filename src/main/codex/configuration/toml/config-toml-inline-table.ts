import { parseTomlKeyPath } from './config-toml-key-path'
import {
  getTomlMultilineCloserLength,
  skipTomlBasicString,
  skipTomlLiteralString
} from './config-toml-line-scan'

type InlineTable = { text: string; end: number }

/** Remove a dotted path by splicing whole members, leaving sibling TOML syntax untouched. */
export function readFilteredTomlInlineTable(
  source: string,
  open: number,
  omit?: readonly string[]
): InlineTable | null {
  const members: string[] = []
  let comments = ''
  let start = open + 1
  let valueEnd = start
  let depth = 0
  for (let position = start; position < source.length; position++) {
    const char = source.charAt(position)
    if (char === '"' || char === "'") {
      position = endOfTomlQuotedToken(source, position) - 1
    } else if (char === '#') {
      const newline = source.indexOf('\n', position)
      if (newline === -1) {
        return null
      }
      position = newline
      continue
    } else if (depth === 0 && (char === ',' || char === '}')) {
      if (omit) {
        const raw = source.slice(start, char === '}' ? valueEnd : position)
        const trivia = /^(?:\s|#[^\n]*)*/.exec(raw)?.[0] ?? ''
        const field = filterInlineMember(raw, trivia.length, omit)
        if (field !== null) {
          members.push(comments + field)
          comments = ''
        } else if (trivia.includes('#')) {
          comments += trivia
        }
      }
      if (char === '}') {
        return {
          text: omit
            ? `{${members.join(',')}${comments}${source.slice(valueEnd, position)}}`
            : source.slice(open, position + 1),
          end: position + 1
        }
      }
      start = position + 1
      valueEnd = start
      continue
    } else if (char === '[' || char === '{') {
      depth++
    } else if (char === ']' || char === '}') {
      depth--
    }
    if (omit && !/[ \t\r\n]/.test(char)) {
      valueEnd = position + 1
    }
  }
  return null
}

function filterInlineMember(
  field: string,
  keyStart: number,
  omit: readonly string[]
): string | null {
  const key = parseTomlKeyPath(field, keyStart)
  if (!key || field[key.end] !== '=') {
    return field
  }
  const count = Math.min(omit.length, key.segments.length)
  if (!key.segments.slice(0, count).every((segment, index) => segment === omit[index])) {
    return field
  }
  if (key.segments.length >= omit.length) {
    return null
  }
  const open = tomlValueStart(field, key.end)
  const nested =
    field[open] === '{' ? readFilteredTomlInlineTable(field, open, omit.slice(count)) : null
  return nested ? field.slice(0, open) + nested.text + field.slice(nested.end) : field
}

/** Skip a quoted token, including multiline contents and quotes adjoining the closer. */
function endOfTomlQuotedToken(source: string, start: number): number {
  const quote = source[start] === '"' ? '"' : "'"
  if (!source.startsWith(quote.repeat(3), start)) {
    return quote === '"'
      ? skipTomlBasicString(source, start + 1)
      : skipTomlLiteralString(source, start + 1)
  }
  for (let index = start + 3; index < source.length; index += 1) {
    if (quote === '"' && source[index] === '\\') {
      index += 1
      continue
    }
    const closing = getTomlMultilineCloserLength(source, index, quote)
    if (closing !== null) {
      return index + closing
    }
  }
  return source.length
}

export function tomlValueStart(source: string, equals: number): number {
  let start = equals + 1
  while (source[start] === ' ' || source[start] === '\t') {
    start++
  }
  return start
}
