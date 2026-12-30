import { tokenizeCustomCommandTemplate } from '#shared/source-control/ai/generation/commit-message-prompt'

const POSIX_ALIAS_NAME = /^[A-Za-z0-9_][A-Za-z0-9_.+:@-]*$/
const ENV_ASSIGNMENT_PREFIX = /^[A-Za-z_][A-Za-z0-9_]*=/
const MAX_ALIAS_NAME_LENGTH = 128

const ANSI_C_SIMPLE_ESCAPES: Readonly<Record<string, string>> = {
  '\\': '\\',
  "'": "'",
  '"': '"',
  a: '\x07',
  b: '\b',
  e: '\x1b',
  E: '\x1b',
  f: '\f',
  n: '\n',
  r: '\r',
  t: '\t',
  v: '\v'
}

type ParsedPosixAliasBody =
  | {
      ok: true
      program: string
      args: string[]
      env?: Record<string, string>
    }
  | {
      ok: false
      reason: 'empty' | 'missingProgram' | 'unsupportedSyntax'
    }

export function isPosixAliasNameCandidate(name: string): boolean {
  return name.length > 0 && name.length <= MAX_ALIAS_NAME_LENGTH && POSIX_ALIAS_NAME.test(name)
}

function decodeAnsiCEscape(input: string, index: number): { value: string; next: number } | null {
  if (index + 1 >= input.length) {
    return null
  }
  const esc = input[index + 1]
  const simple = ANSI_C_SIMPLE_ESCAPES[esc]
  if (simple !== undefined) {
    return { value: simple, next: index + 2 }
  }
  if (esc === 'x') {
    const hex = /^[0-9a-fA-F]{1,2}/.exec(input.slice(index + 2))?.[0]
    if (hex) {
      return { value: String.fromCharCode(Number.parseInt(hex, 16)), next: index + 2 + hex.length }
    }
  }
  if (esc === 'u' || esc === 'U') {
    const pattern = esc === 'u' ? /^[0-9a-fA-F]{1,4}/ : /^[0-9a-fA-F]{1,8}/
    const hex = pattern.exec(input.slice(index + 2))?.[0]
    if (hex) {
      const codePoint = Number.parseInt(hex, 16)
      if (codePoint <= 0x10ffff) {
        return { value: String.fromCodePoint(codePoint), next: index + 2 + hex.length }
      }
    }
  }
  const octal = /^[0-7]{1,3}/.exec(input.slice(index + 1))?.[0]
  if (octal) {
    return {
      value: String.fromCharCode(Number.parseInt(octal, 8) & 0xff),
      next: index + 1 + octal.length
    }
  }
  return { value: `\\${esc}`, next: index + 2 }
}

function decodeAnsiCSegment(input: string, start: number): { value: string; next: number } | null {
  let result = ''
  let i = start
  while (i < input.length) {
    const ch = input[i]
    if (ch === "'") {
      return { value: result, next: i + 1 }
    }
    if (ch !== '\\') {
      result += ch
      i += 1
      continue
    }
    const decoded = decodeAnsiCEscape(input, i)
    if (!decoded) {
      return null
    }
    result += decoded.value
    i = decoded.next
  }
  return null
}

function decodeDoubleQuotedSegment(
  input: string,
  start: number
): { value: string; next: number } | null {
  let result = ''
  let i = start
  while (i < input.length) {
    const ch = input[i]
    if (ch === '"') {
      return { value: result, next: i + 1 }
    }
    if (ch === '\\' && i + 1 < input.length && '$`"\\\n'.includes(input[i + 1])) {
      if (input[i + 1] !== '\n') {
        result += input[i + 1]
      }
      i += 2
      continue
    }
    result += ch
    i += 1
  }
  return null
}

function unquotePosixShellWord(encoded: string): string | null {
  let result = ''
  let i = 0
  while (i < encoded.length) {
    const ch = encoded[i]
    if (ch === "'") {
      const close = encoded.indexOf("'", i + 1)
      if (close === -1) {
        return null
      }
      result += encoded.slice(i + 1, close)
      i = close + 1
      continue
    }
    if (ch === '$' && encoded[i + 1] === "'") {
      const decoded = decodeAnsiCSegment(encoded, i + 2)
      if (!decoded) {
        return null
      }
      result += decoded.value
      i = decoded.next
      continue
    }
    if (ch === '"') {
      const decoded = decodeDoubleQuotedSegment(encoded, i + 1)
      if (!decoded) {
        return null
      }
      result += decoded.value
      i = decoded.next
      continue
    }
    if (ch === '\\') {
      if (i + 1 >= encoded.length) {
        return null
      }
      result += encoded[i + 1]
      i += 2
      continue
    }
    result += ch
    i += 1
  }
  return result
}

/** Decode a single `alias` output line (`alias oc='...'` or `oc='...'` or `oc=opencode`). */
export function parsePosixAliasOutput(rawOutput: string, aliasName: string): string | null {
  if (!isPosixAliasNameCandidate(aliasName)) {
    return null
  }
  const line = rawOutput.replace(/^(?:\r?\n)+|(?:\r?\n)+$/g, '')
  if (!line) {
    return null
  }
  const normalized = line.startsWith('alias ') ? line.slice('alias '.length) : line
  const prefix = `${aliasName}=`
  if (!normalized.startsWith(prefix)) {
    return null
  }
  return unquotePosixShellWord(normalized.slice(prefix.length))
}

function recordEnvAssignment(assignments: Map<string, string>, token: string): void {
  const equals = token.indexOf('=')
  const name = token.slice(0, equals)
  assignments.delete(name)
  assignments.set(name, token.slice(equals + 1))
}

function unwrapCommandAndEnvPrefixes(
  tokens: readonly string[],
  startCursor: number,
  assignments: Map<string, string>
): { ok: true; cursor: number } | { ok: false; reason: 'missingProgram' | 'unsupportedSyntax' } {
  let cursor = startCursor
  for (let pass = 0; pass < 4 && cursor < tokens.length; pass += 1) {
    const head = tokens[cursor]
    if (head === 'command') {
      const next = tokens[cursor + 1]
      if (!next) {
        return { ok: false, reason: 'missingProgram' }
      }
      if (next === '--') {
        cursor += 2
        continue
      }
      if (next.startsWith('-')) {
        return { ok: false, reason: 'unsupportedSyntax' }
      }
      cursor += 1
      continue
    }
    if (head === 'env' || head === '/usr/bin/env') {
      let peek = cursor + 1
      const envEntries: string[] = []
      while (peek < tokens.length && ENV_ASSIGNMENT_PREFIX.test(tokens[peek])) {
        envEntries.push(tokens[peek])
        peek += 1
      }
      if (peek < tokens.length && tokens[peek] === '--') {
        peek += 1
      } else if (peek < tokens.length && tokens[peek].startsWith('-')) {
        // Leave flagged `env` (e.g. `env -u VAR ...`) intact so spawn runs `/usr/bin/env` verbatim.
        break
      }
      for (const entry of envEntries) {
        recordEnvAssignment(assignments, entry)
      }
      cursor = peek
      continue
    }
    break
  }
  return { ok: true, cursor }
}

/** Decompose an alias body into `[envVars] <program> [args...]`, refusing unsafe shell syntax. */
export function parsePosixAliasBody(body: string): ParsedPosixAliasBody {
  const trimmed = body.trim()
  if (!trimmed) {
    return { ok: false, reason: 'empty' }
  }
  if (/[\0\r\n]/.test(trimmed)) {
    return { ok: false, reason: 'unsupportedSyntax' }
  }
  const tokenized = tokenizeCustomCommandTemplate(trimmed, 'escape')
  if (
    !tokenized.ok ||
    tokenized.spans.some(
      (span) => span.divergesFromShell || span.unquotedShellSyntax || span.shellExpands
    )
  ) {
    return { ok: false, reason: 'unsupportedSyntax' }
  }
  const { tokens, spans } = tokenized
  const assignments = new Map<string, string>()
  let cursor = 0
  while (cursor < tokens.length) {
    const span = spans[cursor]
    if (!span || !ENV_ASSIGNMENT_PREFIX.test(trimmed.slice(span.start, span.end))) {
      break
    }
    recordEnvAssignment(assignments, tokens[cursor])
    cursor += 1
  }
  const unwrapped = unwrapCommandAndEnvPrefixes(tokens, cursor, assignments)
  if (!unwrapped.ok) {
    return unwrapped
  }
  const program = tokens[unwrapped.cursor]
  if (!program) {
    return { ok: false, reason: 'missingProgram' }
  }
  return {
    ok: true,
    program,
    args: tokens.slice(unwrapped.cursor + 1),
    ...(assignments.size > 0 ? { env: Object.fromEntries(assignments) } : {})
  }
}
