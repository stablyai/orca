import { canChangeShellWord } from '../../shell/launch/literal-command-word'
import * as commandTokens from '../../source-control/ai/generation/commit-message-prompt'
import * as ps from '../../shell/launch/powershell-native-argument'

/** posix output must parse identically across Unix shells including fish; remote/WSL shell detection is not reliable enough to choose a separate dialect. */
export type AgentStartupShell = 'posix' | 'powershell' | 'cmd'

type WindowsStartupShell = Extract<AgentStartupShell, 'powershell' | 'cmd'>

/** The emitted Unix forms use env prefixes, sh -c and semicolon chaining accepted by fish too. */
export function isPosixStartupShell(shell: AgentStartupShell): boolean {
  return shell === 'posix'
}

export type StartupCommandTokens =
  | { ok: true; tokens: string[]; spans: commandTokens.CommandTokenSpan[] }
  | { ok: false; error: string }

/** Odd backslashes make the quote literal to CommandLineToArgvW, so cmd/tokenizer word boundaries diverge. */
function countPrecedingBackslashes(value: string, quoteIndex: number): number {
  let backslashes = 0
  while (value[quoteIndex - 1 - backslashes] === '\\') {
    backslashes += 1
  }
  return backslashes
}

function tokenizeWindowsStartupCommand(
  value: string,
  shell: WindowsStartupShell,
  rejectExpansions: boolean
): StartupCommandTokens {
  const tokens: string[] = []
  const spans: commandTokens.CommandTokenSpan[] = []
  let token = ''
  let tokenStart = 0
  let divergesFromShell = false
  let shellExpands = false
  let quote: "'" | '"' | null = null
  let tokenStarted = false
  for (let index = 0; index < value.length; index += 1) {
    const char = value[index]
    if (rejectExpansions && canChangeShellWord(shell, value, index, quote, !tokenStarted)) {
      return { ok: false, error: 'The command must contain only literal shell words.' }
    }
    const escape = shell === 'cmd' ? '^' : '`'
    // cmd keeps carets literal inside double quotes; PowerShell keeps backticks literal inside single quotes.
    const isEscape =
      char === escape &&
      index + 1 < value.length &&
      !(shell === 'cmd' && quote === '"') &&
      !(shell === 'powershell' && quote === "'")
    if (isEscape) {
      const next = value[index + 1]
      const wasTokenStarted = tokenStarted
      if (!tokenStarted) {
        tokenStart = index
      }
      tokenStarted = true
      if (
        shell === 'powershell' &&
        quote === '"' &&
        (next === 'n' || next === 'r' || next === 't')
      ) {
        token += next === 'n' ? '\n' : next === 'r' ? '\r' : '\t'
        index += 1
        continue
      }
      // cmd strips carets outside quotes, allowing the child parser to split/reopen tokens.
      // PowerShell treats continuations, recognized escapes and leading escaped whitespace differently; mark these unmodelable.
      // Treat bare CR conservatively too: pwsh 7 retains it and Windows PowerShell 5.1 is unverified.
      divergesFromShell ||=
        (shell === 'cmd' ? /[\s"]/.test(next) : /[\n\r]/.test(next)) ||
        // Leading backtick-whitespace disappears without producing a token.
        (shell === 'powershell' && !wasTokenStarted && /\s/.test(next)) ||
        // Recognized PowerShell escapes change values in both bare and quoted arguments.
        (shell === 'powershell' && '0abefnrtuv'.includes(next))
      token += next
      index += 1
      continue
    }
    if (quote) {
      // Nested quoting inside PowerShell $(…) is outside this tokenizer’s model.
      divergesFromShell ||=
        shell === 'powershell' &&
        quote === '"' &&
        char === '$' &&
        (value[index + 1] === '(' || value[index + 1] === '{')
      // cmd expands %VAR% inside quotes too; ! stays literal, as Orca's cmd quoting assumes delayed expansion is off.
      shellExpands ||= shell === 'cmd' ? char === '%' : quote === '"' && char === '$'
      // ps.quotePowerShellLiteral doubles ‘ ’ ‚ ‛; a lone one stays text so typed smart apostrophes still launch.
      if (
        shell === 'powershell' &&
        quote === "'" &&
        ps.POWERSHELL_TYPOGRAPHIC_SINGLE_QUOTES.includes(char) &&
        ps.POWERSHELL_TYPOGRAPHIC_SINGLE_QUOTES.includes(value[index + 1])
      ) {
        token += value[index + 1]
        index += 1
        continue
      }
      if (char === quote) {
        if (shell === 'cmd' && char === '"') {
          const backslashes = countPrecedingBackslashes(value, index)
          if (backslashes % 2 === 1) {
            divergesFromShell = true
            quote = null
          } else {
            if (backslashes > 0) {
              token = token.slice(0, -(backslashes / 2))
            }
            if (value[index + 1] === '"') {
              token += '"'
              index += 1
            } else {
              quote = null
            }
          }
        } else if (shell === 'powershell' && value[index + 1] === quote) {
          token += quote
          index += 1
        } else {
          quote = null
        }
      } else {
        token += char
      }
      tokenStarted = true
      continue
    }
    if (char === "'" || char === '"') {
      divergesFromShell ||=
        shell === 'cmd' && char === '"' && countPrecedingBackslashes(value, index) % 2 === 1
      quote = char
      // cmd treats single quotes literally; grouped tokens cannot be trusted as argv.
      divergesFromShell ||= shell === 'cmd' && char === "'"
      if (!tokenStarted) {
        tokenStart = index
      }
      tokenStarted = true
    } else if (/\s/.test(char)) {
      if (tokenStarted) {
        tokens.push(token)
        spans.push({ start: tokenStart, end: index, divergesFromShell, shellExpands })
        token = ''
        tokenStarted = false
        divergesFromShell = false
        shellExpands = false
      }
    } else {
      if (!tokenStarted) {
        tokenStart = index
      }
      // A trailing escape would swallow a separator appended after this command.
      divergesFromShell ||= char === escape && index + 1 >= value.length
      divergesFromShell ||=
        ';&|<>'.includes(char) ||
        (shell === 'powershell' &&
          // Bare parentheses evaluate and braces create script blocks; span splicing cannot model them.
          ('(){}'.includes(char) ||
            (char === '#' && !tokenStarted) ||
            (char === '$' && (value[index + 1] === '(' || value[index + 1] === '{'))))
      shellExpands ||=
        shell === 'cmd' ? char === '%' : char === '$' || (char === '@' && !tokenStarted)
      token += char
      tokenStarted = true
    }
  }
  if (quote) {
    return { ok: false, error: 'Unclosed quote in command template.' }
  }
  if (tokenStarted) {
    tokens.push(token)
    spans.push({ start: tokenStart, end: value.length, divergesFromShell, shellExpands })
  }
  return { ok: true, tokens, spans }
}

export function tokenizeStartupCommand(
  value: string,
  shell: AgentStartupShell,
  options?: { rejectExpansions: boolean }
): StartupCommandTokens {
  const rejectExpansions = options?.rejectExpansions === true
  // Unix settings text is tokenized once then re-quoted, so workspace shells must not change its meaning. Windows shells reparse the built line separately.
  return shell === 'posix'
    ? commandTokens.tokenizeCustomCommandTemplate(value, 'escape', rejectExpansions)
    : tokenizeWindowsStartupCommand(value, shell, rejectExpansions)
}

export function resolveStartupShell(
  platform: NodeJS.Platform | null | undefined,
  shell?: AgentStartupShell
): AgentStartupShell {
  return shell ?? (platform === 'win32' ? 'powershell' : 'posix')
}

/** Fish single quotes interpret backslashes/apostrophes unlike sh. Emit those characters in double-quoted fragments between literal runs so all Unix shells receive the same argument.
 * Verified with sh/bash/zsh/dash/fish 4.7.1 across paths, expansions, operators, controls and Unicode; see fish-startup-arg-quoting.live-fish.test.ts. */
function quotePortableUnixArg(value: string): string {
  if (!value) {
    return "''"
  }
  const parts: string[] = []
  let literal = ''
  const flushLiteral = (): void => {
    if (literal) {
      parts.push(`'${literal}'`)
      literal = ''
    }
  }
  for (const char of value) {
    if (char === "'") {
      flushLiteral()
      parts.push(`"'"`)
    } else if (char === '\\') {
      flushLiteral()
      parts.push(`"\\\\"`)
    } else {
      literal += char
    }
  }
  flushLiteral()
  return parts.join('')
}

function quoteCmdStartupArg(value: string): string {
  if (!value) {
    return '""'
  }
  // Inside "...", cmd.exe treats ^&|<>() literally; double quotes/trailing backslashes for
  // CommandLineToArgvW, and keep % outside quotes so cmd never expands %VAR%.
  return value
    .split('%')
    .map((part) => {
      if (!part) {
        return ''
      }
      const escaped = part.replace(/(\\*)"/g, '$1$1""').replace(/(\\+)$/, '$1$1')
      return `"${escaped}"`
    })
    .join('^%')
}

export function quoteStartupArg(value: string, shell: AgentStartupShell): string {
  if (shell === 'powershell') {
    return ps.quotePowerShellLiteral(value)
  }
  if (shell === 'cmd') {
    return quoteCmdStartupArg(value)
  }
  return quotePortableUnixArg(value)
}

export function buildShellCommandFromArgv(
  args: readonly string[],
  shell: AgentStartupShell
): string {
  const command = args.map((arg) => quoteStartupArg(arg, shell)).join(' ')
  if (shell === 'powershell' && command) {
    return `& ${command}`
  }
  return command
}

const ENV_VAR_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/

/** Clear in the calling shell using self-contained fish/sh branches: copied commands may run without Orca wrappers. unset is absent in fish; sh set -e enables errexit.
 * Guard branches independently (already-unset fish erase fails), bypass test aliases with command test, and finish with true for a clean prompt status.
 * Use --erase so a false fish_pid match cannot enable sh errexit; -g preserves user universal variables while revealing any value shadowed by injected globals.
 * Known limit: sh set -u aborts on unset fish_pid; nounset-safe expansion does not parse in fish. Avoid executable probes such as math: they can launch arbitrary PATH programs (measured 10.4s).
 * Verified set/unset variables, no stderr and exit 0 in sh/bash/zsh/dash/ksh/fish; fish does not export its fish_pid marker. */
export function clearEnvCommand(
  name: string | readonly string[],
  shell: AgentStartupShell
): string {
  const names = typeof name === 'string' ? [name] : [...name]
  // Names enter shell syntax directly; require identifiers to prevent injection or deleting arbitrary session variables. Callers use fixed names.
  for (const each of names) {
    if (!ENV_VAR_NAME.test(each)) {
      throw new Error(
        `clearEnvCommand: ${JSON.stringify(each)} is not an environment variable name`
      )
    }
  }
  if (shell === 'powershell') {
    return names.map((each) => `Remove-Item Env:${each} -ErrorAction SilentlyContinue`).join('; ')
  }
  if (shell === 'cmd') {
    return names.map((each) => `set "${each}="`).join(' & ')
  }
  const joined = names.join(' ')
  return (
    `command test -n "$fish_pid" && set --erase -g ${joined}; ` +
    `command test -z "$fish_pid" && unset ${joined}; true`
  )
}

/** Change only the child environment with env -u so copied Unix launches work under set -u without expanding fish_pid.
 * Calling-shell clearEnvCommand can abort on that unset marker; verified child-only removal in sh/bash/zsh/dash/ksh/fish, including nounset. */
export function withoutEnvCommand(
  names: readonly string[],
  command: string,
  shell: AgentStartupShell
): string {
  if (names.length === 0) {
    return command
  }
  if (shell !== 'posix') {
    // Windows has no env -u; clear in place without a nounset mode that could abort the line.
    return `${clearEnvCommand(names, shell)}${commandSeparator(shell)}${command}`
  }
  for (const name of names) {
    if (!ENV_VAR_NAME.test(name)) {
      throw new Error(
        `withoutEnvCommand: ${JSON.stringify(name)} is not an environment variable name`
      )
    }
  }
  return `env ${names.map((name) => `-u ${name}`).join(' ')} ${command}`
}

export function commandSeparator(shell: AgentStartupShell): string {
  return shell === 'cmd' ? ' & ' : '; '
}

export type AgentCliArgsPlan = { ok: true; suffix: string } | { ok: false; error: string }

export function planAgentCliArgsSuffix(
  agentArgs: string | null | undefined,
  shell: AgentStartupShell
): AgentCliArgsPlan {
  const trimmed = agentArgs?.trim()
  if (!trimmed) {
    return { ok: true, suffix: '' }
  }
  const tokenized = tokenizeStartupCommand(trimmed, shell)
  if (!tokenized.ok) {
    return { ok: false, error: `CLI arguments are invalid: ${tokenized.error}` }
  }
  return {
    ok: true,
    suffix: tokenized.tokens.map((token) => quoteStartupArg(token, shell)).join(' ')
  }
}
