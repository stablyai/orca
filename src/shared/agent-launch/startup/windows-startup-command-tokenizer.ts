import { canChangeShellWord } from '../../shell/launch/literal-command-word'
import type { CommandTokenSpan } from '../../source-control/ai/generation/commit-message-prompt'
import { POWERSHELL_TYPOGRAPHIC_SINGLE_QUOTES } from '../../shell/launch/powershell-native-argument'
import type { StartupCommandTokens, WindowsStartupShell } from './tui-agent-startup-shell'

type Quote = "'" | '"'
type OpenToken = { text: string } & Omit<CommandTokenSpan, 'end'>
/** How many characters a read took, and whether it ended the quoted run. */
type QuotedRead = { width: 1 | 2; closesQuote: boolean }

const TEXT: QuotedRead = { width: 1, closesQuote: false }
const DOUBLED_QUOTE: QuotedRead = { width: 2, closesQuote: false }
const CLOSING_QUOTE: QuotedRead = { width: 1, closesQuote: true }

const ESCAPE_CHARACTER = { cmd: '^', powershell: '`' } as const

const opensPowerShellExpression = (next: string | undefined): boolean =>
  next === '(' || next === '{'

/** Odd backslashes make the quote literal to CommandLineToArgvW, so cmd/tokenizer word boundaries diverge. */
function countPrecedingBackslashes(value: string, quoteIndex: number): number {
  let backslashes = 0
  while (value[quoteIndex - 1 - backslashes] === '\\') {
    backslashes += 1
  }
  return backslashes
}

function startsEscape(
  value: string,
  index: number,
  shell: WindowsStartupShell,
  quote: Quote | null
): boolean {
  // cmd keeps carets literal inside double quotes; PowerShell keeps backticks literal inside single quotes.
  const literalInside: Quote = shell === 'cmd' ? '"' : "'"
  return (
    value[index] === ESCAPE_CHARACTER[shell] && index + 1 < value.length && quote !== literalInside
  )
}

function readCmdEscape(escaped: string, token: OpenToken): void {
  // cmd strips carets outside quotes, allowing the child parser to split/reopen tokens.
  token.divergesFromShell ||= /[\s"]/.test(escaped)
  token.text += escaped
}

function readPowerShellEscape(escaped: string, quote: Quote | null, token: OpenToken): void {
  if (quote === '"' && (escaped === 'n' || escaped === 'r' || escaped === 't')) {
    token.text += { n: '\n', r: '\r', t: '\t' }[escaped]
    return
  }
  token.divergesFromShell ||=
    // Treat bare CR as a continuation too: pwsh 7 retains it and Windows PowerShell 5.1 is unverified.
    /[\n\r]/.test(escaped) ||
    // Recognized PowerShell escapes change values in both bare and quoted arguments.
    '0abefnrtuv'.includes(escaped)
  token.text += escaped
}

function readCmdQuoted(value: string, index: number, quote: Quote, token: OpenToken): QuotedRead {
  const char = value[index]
  // cmd expands %VAR% inside quotes too; ! stays literal, as Orca's cmd quoting assumes delayed expansion is off.
  token.shellExpands ||= char === '%'
  if (char !== quote) {
    token.text += char
    return TEXT
  }
  if (char === "'") {
    return CLOSING_QUOTE
  }
  const backslashes = countPrecedingBackslashes(value, index)
  if (backslashes % 2 === 1) {
    token.divergesFromShell = true
    return CLOSING_QUOTE
  }
  if (backslashes > 0) {
    token.text = token.text.slice(0, -(backslashes / 2))
  }
  if (value[index + 1] === '"') {
    token.text += '"'
    return DOUBLED_QUOTE
  }
  return CLOSING_QUOTE
}

function readPowerShellQuoted(
  value: string,
  index: number,
  quote: Quote,
  token: OpenToken
): QuotedRead {
  const char = value[index]
  const next = value[index + 1]
  if (quote === '"' && char === '$') {
    token.shellExpands = true
    // Nested quoting inside PowerShell $(…) is outside this tokenizer’s model.
    token.divergesFromShell ||= opensPowerShellExpression(next)
  }
  // quotePowerShellLiteral doubles ‘ ’ ‚ ‛; a lone one stays text so typed smart apostrophes still launch.
  if (
    quote === "'" &&
    POWERSHELL_TYPOGRAPHIC_SINGLE_QUOTES.includes(char) &&
    POWERSHELL_TYPOGRAPHIC_SINGLE_QUOTES.includes(next)
  ) {
    token.text += next
    return DOUBLED_QUOTE
  }
  if (char !== quote) {
    token.text += char
    return TEXT
  }
  if (next === quote) {
    token.text += quote
    return DOUBLED_QUOTE
  }
  return CLOSING_QUOTE
}

function openCmdQuote(value: string, index: number, token: OpenToken): void {
  token.divergesFromShell ||=
    // cmd treats single quotes literally; grouped tokens cannot be trusted as argv.
    value[index] === "'" || countPrecedingBackslashes(value, index) % 2 === 1
}

function readCmdBare(char: string, token: OpenToken): void {
  token.divergesFromShell ||= ';&|<>'.includes(char)
  token.shellExpands ||= char === '%'
  token.text += char
}

function readPowerShellBare(
  char: string,
  next: string | undefined,
  startsToken: boolean,
  token: OpenToken
): void {
  token.divergesFromShell ||=
    // Bare parentheses evaluate and braces create script blocks; span splicing cannot model them.
    ';&|<>(){}'.includes(char) ||
    (char === '#' && startsToken) ||
    (char === '$' && opensPowerShellExpression(next))
  token.shellExpands ||= char === '$' || (char === '@' && startsToken)
  token.text += char
}

/** Splits a cmd or PowerShell command into argv, marking tokens the shell itself would read differently. */
export function tokenizeWindowsStartupCommand(
  value: string,
  shell: WindowsStartupShell,
  rejectExpansions = false
): StartupCommandTokens {
  const tokens: string[] = []
  const spans: CommandTokenSpan[] = []
  let token: OpenToken | null = null
  let quote: Quote | null = null
  const finishToken = (end: number): void => {
    if (token) {
      const { text, ...span } = token
      tokens.push(text)
      spans.push({ ...span, end })
      token = null
    }
  }
  for (let index = 0; index < value.length; index += 1) {
    if (rejectExpansions && canChangeShellWord(shell, value, index, quote, token === null)) {
      return { ok: false, error: 'The command must contain only literal shell words.' }
    }
    const char = value[index]
    const next = value[index + 1]
    if (!quote && /\s/.test(char)) {
      finishToken(index)
      continue
    }
    const startsToken = token === null
    token ??= { text: '', start: index, divergesFromShell: false, shellExpands: false }
    if (startsEscape(value, index, shell, quote)) {
      if (shell === 'cmd') {
        readCmdEscape(next, token)
      } else {
        // Leading backtick-whitespace disappears without producing a token.
        token.divergesFromShell ||= startsToken && /\s/.test(next)
        readPowerShellEscape(next, quote, token)
      }
      index += 1
    } else if (quote) {
      const readQuoted = shell === 'cmd' ? readCmdQuoted : readPowerShellQuoted
      const read = readQuoted(value, index, quote, token)
      index += read.width - 1
      if (read.closesQuote) {
        quote = null
      }
    } else if (char === "'" || char === '"') {
      quote = char
      if (shell === 'cmd') {
        openCmdQuote(value, index, token)
      }
    } else {
      // An escape left here ends the command and would swallow a separator appended after it.
      token.divergesFromShell ||= char === ESCAPE_CHARACTER[shell]
      if (shell === 'cmd') {
        readCmdBare(char, token)
      } else {
        readPowerShellBare(char, next, startsToken, token)
      }
    }
  }
  if (quote) {
    return { ok: false, error: 'Unclosed quote in command template.' }
  }
  finishToken(value.length)
  return { ok: true, tokens, spans }
}
