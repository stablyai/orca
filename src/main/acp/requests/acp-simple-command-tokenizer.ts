// Fail-closed single-command shell tokenizer shared by Antigravity worker orchestration approval.

const MAX_COMMAND_CHARS = 32_768
const PLAIN_WORD_POSIX = /^[A-Za-z0-9._/:=@,+-]+$/
const PLAIN_WORD_WIN32_ARG = /^[A-Za-z0-9._/:=@+-]+$/
const PLAIN_WORD_WIN32_LAUNCHER = /^[A-Za-z0-9._/\\:=@+-]+$/
const LONG_FLAG_ASSIGNMENT = /^--[a-z0-9-]+=$/
// PowerShell treats Unicode dashes and curly quotes (U+2013..U+201E) as dashes and quotes.
const WINDOWS_CURLY_QUOTE_OR_DASH = /[\u2013-\u201E]/
// oxlint-disable-next-line no-control-regex -- reject NUL, CR, LF, and invisible control bytes
const CONTROL_OR_INVISIBLE = /[\0-\x08\x0A-\x1F\x7F\x85\u2028\u2029\uFEFF]/
const WINDOWS_UNSAFE_DOUBLE_QUOTE = /[$`%!&|<>^]/
const POSIX_UNSAFE_DOUBLE_QUOTE = /[$`]/

function parseSingleQuoted(
  command: string,
  start: number,
  platform: NodeJS.Platform
): { text: string; nextIndex: number } | null {
  // cmd.exe does not treat single quotes as quoting, so `'a --to b'` would split into flags.
  if (platform === 'win32') {
    return null
  }
  const close = command.indexOf("'", start + 1)
  if (close === -1) {
    return null
  }
  const text = command.slice(start + 1, close)
  // Fish treats `\'` as an escape inside single quotes; reject backslashes here to stay shell-agnostic.
  if (text.includes('\\')) {
    return null
  }
  return { text, nextIndex: close + 1 }
}

function parseDoubleQuoted(
  command: string,
  start: number,
  platform: NodeJS.Platform
): { text: string; nextIndex: number } | null {
  let out = ''
  for (let index = start + 1; index < command.length; index += 1) {
    const ch = command[index]!
    if (ch === '"') {
      if (platform === 'win32' && out.endsWith('\\')) {
        return null
      }
      return { text: out, nextIndex: index + 1 }
    }
    if (platform === 'win32') {
      if (WINDOWS_UNSAFE_DOUBLE_QUOTE.test(ch)) {
        return null
      }
      // PowerShell does not escape \" inside double quotes, so \" would terminate the quote early.
      if (ch === '\\' && command[index + 1] === '"') {
        return null
      }
      out += ch
      continue
    }
    if (POSIX_UNSAFE_DOUBLE_QUOTE.test(ch)) {
      return null
    }
    if (ch === '\\') {
      const next = command[index + 1]
      if (next !== '"' && next !== '\\') {
        return null
      }
      out += next
      index += 1
      continue
    }
    out += ch
  }
  return null
}

function isTokenBoundary(command: string, index: number): boolean {
  return index >= command.length || command[index] === ' ' || command[index] === '\t'
}

function isQuote(ch: string | undefined): boolean {
  return ch === "'" || ch === '"'
}

/** An unquoted word that every shell passes on unchanged. */
function isPlainWord(word: string, platform: NodeJS.Platform, isLauncher: boolean): boolean {
  if (word.startsWith('=') || word.startsWith('@')) {
    return false
  }
  if (platform !== 'win32') {
    return PLAIN_WORD_POSIX.test(word)
  }
  // PowerShell splits `-x...` and `--x:...` into parameters, and arguments at `,`.
  if (word.startsWith('--') ? word.includes(':') : word.startsWith('-')) {
    return false
  }
  return isLauncher
    ? PLAIN_WORD_WIN32_LAUNCHER.test(word) && !word.endsWith('\\')
    : PLAIN_WORD_WIN32_ARG.test(word)
}

/** Splits a single simple command into argv words; returns null on any shell metacharacter or hazard. */
export function tokenizeSimpleCommand(command: string, platform: NodeJS.Platform): string[] | null {
  if (
    command.length === 0 ||
    command.length > MAX_COMMAND_CHARS ||
    CONTROL_OR_INVISIBLE.test(command) ||
    (platform === 'win32' && WINDOWS_CURLY_QUOTE_OR_DASH.test(command))
  ) {
    return null
  }
  const tokens: string[] = []
  let index = 0
  while (index < command.length) {
    while (index < command.length && isTokenBoundary(command, index)) {
      index += 1
    }
    if (index >= command.length) {
      break
    }
    const start = index
    while (!isTokenBoundary(command, index) && !isQuote(command[index])) {
      index += 1
    }
    const word = command.slice(start, index)
    if (isQuote(command[index])) {
      // Support `--flag="value"` and `--flag='value'` without permitting general mixed quoting.
      if (word !== '' && !LONG_FLAG_ASSIGNMENT.test(word)) {
        return null
      }
      const quoted =
        command[index] === "'"
          ? parseSingleQuoted(command, index, platform)
          : parseDoubleQuoted(command, index, platform)
      if (!quoted || !isTokenBoundary(command, quoted.nextIndex)) {
        return null
      }
      tokens.push(word + quoted.text)
      index = quoted.nextIndex
      continue
    }
    if (!isPlainWord(word, platform, tokens.length === 0)) {
      return null
    }
    tokens.push(word)
  }
  return tokens.length > 0 ? tokens : null
}
