// Fail-closed single-command shell tokenizer shared by Antigravity worker orchestration approval.

const MAX_COMMAND_CHARS = 32_768
const PLAIN_WORD_POSIX = /^[A-Za-z0-9._/:=@,+-]+$/
const PLAIN_WORD_WIN32_ARG = /^[A-Za-z0-9._/:=@+-]+$/
const PLAIN_WORD_WIN32_LAUNCHER = /^[A-Za-z0-9._/\\:=@+-]+$/
const LONG_FLAG_ASSIGNMENT = /^(--[a-z0-9-]+)=([\s\S]*)$/
// PowerShell treats Unicode dashes and curly quotes (U+2013..U+201E) as dashes and quotes.
const WINDOWS_CURLY_QUOTE_OR_DASH = /[\u2013-\u201E]/
// oxlint-disable-next-line no-control-regex -- LF is checked inside each token, including quoted strings
const CONTROL_OR_INVISIBLE = /[\0-\x08\x0B-\x1F\x7F\x85\u2028\u2029\uFEFF]/
const WINDOWS_UNSAFE_DOUBLE_QUOTE = /[$`%!&|<>^]/
const POSIX_UNSAFE_DOUBLE_QUOTE = /[$`]/

function parseSingleQuoted(
  command: string,
  start: number,
  platform: NodeJS.Platform,
  allowParagraphs: boolean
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
  if (text.includes('\\') || (!allowParagraphs && text.includes('\n'))) {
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
    if (ch === '\n') {
      return null
    }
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
    while (index < command.length && (command[index] === ' ' || command[index] === '\t')) {
      index += 1
    }
    if (index >= command.length) {
      break
    }
    const ch = command[index]!
    if (ch === "'" || ch === '"') {
      const parsed =
        ch === "'"
          ? parseSingleQuoted(command, index, platform, tokens.at(-1) === '--body')
          : parseDoubleQuoted(command, index, platform)
      if (!parsed || !isTokenBoundary(command, parsed.nextIndex)) {
        return null
      }
      tokens.push(parsed.text)
      index = parsed.nextIndex
      continue
    }
    let end = index
    while (
      end < command.length &&
      command[end] !== ' ' &&
      command[end] !== '\t' &&
      command[end] !== "'" &&
      command[end] !== '"'
    ) {
      end += 1
    }
    const prefix = command.slice(index, end)
    // Support `--flag="value"` and `--flag='value'` without permitting general mixed quoting.
    if (end < command.length && (command[end] === "'" || command[end] === '"')) {
      const assignment = LONG_FLAG_ASSIGNMENT.exec(prefix)
      if (!assignment || assignment[2] !== '') {
        return null
      }
      const parsed =
        command[end] === "'"
          ? parseSingleQuoted(command, end, platform, assignment[1] === '--body')
          : parseDoubleQuoted(command, end, platform)
      if (!parsed || !isTokenBoundary(command, parsed.nextIndex)) {
        return null
      }
      tokens.push(`${assignment[1]}=${parsed.text}`)
      index = parsed.nextIndex
      continue
    }
    // On win32: reject `,` (PS array split), single `-` or `--...:` (PS parameter split), and `\` outside token 0.
    const allowWinBackslash = platform === 'win32' && tokens.length === 0
    const plainWord =
      platform === 'win32'
        ? allowWinBackslash
          ? PLAIN_WORD_WIN32_LAUNCHER
          : PLAIN_WORD_WIN32_ARG
        : PLAIN_WORD_POSIX
    const unsafeWinParam =
      platform === 'win32' &&
      ((prefix.startsWith('-') && !prefix.startsWith('--')) ||
        (prefix.startsWith('--') && prefix.includes(':')))
    if (
      !plainWord.test(prefix) ||
      prefix.startsWith('=') ||
      prefix.startsWith('@') ||
      unsafeWinParam ||
      (allowWinBackslash && prefix.endsWith('\\'))
    ) {
      return null
    }
    tokens.push(prefix)
    index = end
  }
  return tokens.length > 0 ? tokens : null
}
