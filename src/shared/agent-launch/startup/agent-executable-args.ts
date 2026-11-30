// Launch-only args spliced in right after an agent's executable in a startup command, so a prompt,
// a `--` or a resume selector after it keeps its meaning.
import {
  isPosixStartupShell,
  tokenizeStartupCommand,
  type AgentStartupShell
} from './tui-agent-startup-shell'

const ENV_VAR_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/
const POSIX_ENV_ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/

const POSIX_DRAFT_CLEANUP_SUFFIX =
  /; command test -n "\$fish_pid" && set --erase -g ([A-Za-z_][A-Za-z0-9_]*(?: [A-Za-z_][A-Za-z0-9_]*)*); command test -z "\$fish_pid" && unset \1; true$/
const POWERSHELL_DRAFT_CLEANUP_SUFFIX =
  /(?:; Remove-Item Env:[A-Za-z_][A-Za-z0-9_]* -ErrorAction SilentlyContinue)+$/
const CMD_DRAFT_CLEANUP_SUFFIX = /(?: & set "[A-Za-z_][A-Za-z0-9_]*=")+$/

/** An executable token for `names` (a path, or with a Windows launcher extension). */
export function isAgentExecutableToken(token: string, names: readonly string[]): boolean {
  const base = (token.split(/[\\/]/).pop() ?? '').toLowerCase()
  const stem = base.replace(/\.(exe|cmd|bat|ps1)$/, '')
  return names.includes(stem)
}

const ESCAPE_CHAR: Record<AgentStartupShell, string> = { posix: '\\', powershell: '`', cmd: '^' }

function scanShellTokenEnd(
  command: string,
  start: number,
  shell: AgentStartupShell,
  stopAtSemicolon: boolean
): number {
  let quote: "'" | '"' | null = null
  let i = start
  const esc = ESCAPE_CHAR[shell]
  while (i < command.length) {
    const ch = command[i]
    if (quote === null) {
      if (/\s/.test(ch) || (stopAtSemicolon && ch === ';')) {
        break
      }
      if (ch === esc && i + 1 < command.length) {
        i += 2
      } else if (ch === "'" || ch === '"') {
        quote = ch
        i += 1
      } else {
        i += 1
      }
    } else if (quote === '"' && shell !== 'cmd' && ch === esc && i + 1 < command.length) {
      i += 2
    } else if (ch === quote) {
      const doubled =
        (shell === 'powershell' && quote === "'") || (shell === 'cmd' && quote === '"')
      if (doubled && command[i + 1] === quote) {
        i += 2
      } else {
        quote = null
        i += 1
      }
    } else {
      i += 1
    }
  }
  return quote === null && i > start ? i : -1
}

function consumeTokenPrefix(
  command: string,
  pos: number,
  shell: AgentStartupShell,
  lead: RegExp,
  sep: RegExp,
  stopAtSemicolon: boolean,
  accept: (token: string) => boolean = Boolean
): number {
  const leadMatch = lead.exec(command.slice(pos))
  if (!leadMatch) {
    return -1
  }
  const argStart = pos + leadMatch[0].length
  const argEnd = scanShellTokenEnd(command, argStart, shell, stopAtSemicolon)
  if (argEnd <= argStart) {
    return -1
  }
  const parsed = tokenizeStartupCommand(command.slice(argStart, argEnd), shell)
  if (
    !parsed.ok ||
    parsed.tokens.length !== 1 ||
    parsed.spans[0].divergesFromShell ||
    !accept(parsed.tokens[0])
  ) {
    return -1
  }
  const sepMatch = sep.exec(command.slice(argEnd))
  return sepMatch ? argEnd + sepMatch[0].length : -1
}

const DRAFT_CLEANUP_SUFFIX: Record<AgentStartupShell, RegExp> = {
  posix: POSIX_DRAFT_CLEANUP_SUFFIX,
  powershell: POWERSHELL_DRAFT_CLEANUP_SUFFIX,
  cmd: CMD_DRAFT_CLEANUP_SUFFIX
}

function nextSetupPrefixEnd(command: string, pos: number, shell: AgentStartupShell): number {
  const rest = command.slice(pos)
  if (isPosixStartupShell(shell)) {
    const envUnset = /^env(?:[ \t]+-u[ \t]+[A-Za-z_][A-Za-z0-9_]*)+[ \t]+/.exec(rest)
    if (envUnset) {
      return pos + envUnset[0].length
    }
    const cd = consumeTokenPrefix(command, pos, shell, /^cd[ \t]+/, /^[ \t]+&&[ \t]+/, false)
    if (cd > pos || !POSIX_ENV_ASSIGNMENT.test(rest)) {
      return cd
    }
    const assigned = consumeTokenPrefix(command, pos, shell, /^/, /^[ \t]+/, false, () => true)
    return assigned < command.length ? assigned : -1
  }
  if (shell === 'powershell') {
    const clear =
      /^Remove-Item[ \t]+Env:[A-Za-z_][A-Za-z0-9_]*[ \t]+-ErrorAction[ \t]+SilentlyContinue;[ \t]+/.exec(
        rest
      )
    return clear
      ? pos + clear[0].length
      : Math.max(
          consumeTokenPrefix(
            command,
            pos,
            shell,
            /^Set-Location[ \t]+-LiteralPath[ \t]+/,
            /^;[ \t]+/,
            true
          ),
          consumeTokenPrefix(
            command,
            pos,
            shell,
            /^\$env:[A-Za-z_][A-Za-z0-9_]*=/,
            /^;[ \t]+/,
            true,
            () => true
          )
        )
  }
  const clear = /^set[ \t]+"[A-Za-z_][A-Za-z0-9_]*="[ \t]+&&?[ \t]+/i.exec(rest)
  return clear
    ? pos + clear[0].length
    : Math.max(
        consumeTokenPrefix(command, pos, shell, /^cd[ \t]+\/d[ \t]+/i, /^[ \t]+&&[ \t]+/, false),
        consumeTokenPrefix(command, pos, shell, /^set[ \t]+/i, /^[ \t]+&&?[ \t]+/, false, (token) =>
          POSIX_ENV_ASSIGNMENT.test(token)
        )
      )
}

/**
 * The `[start, end)` span of the agent invocation inside Orca's known subfolder-resume prefixes
 * (`cd ... &&`, `Set-Location ...;`, env setup) and trailing draft-cleanup suffixes.
 */
export function unwrapAgentCommandSlice(
  command: string,
  shell: AgentStartupShell
): { start: number; end: number } {
  const suffix = DRAFT_CLEANUP_SUFFIX[shell].exec(command)
  const end = suffix ? suffix.index : command.length
  const head = command.slice(0, end)
  let start = 0
  while (start < end) {
    const next = nextSetupPrefixEnd(head, start, shell)
    if (next <= start) {
      break
    }
    start = next
  }
  return start < end ? { start, end } : { start: 0, end: command.length }
}

function isKnownPrefixCommand(token: string | null, shell: AgentStartupShell): boolean {
  if (!token) {
    return false
  }
  if (shell === 'powershell') {
    return token === 'Set-Location' || token === 'Remove-Item' || token.startsWith('$env:')
  }
  const lower = token.toLowerCase()
  return lower === 'cd' || (shell === 'cmd' && lower === 'set')
}

/** Accept the executable only in command position (start, wrapper --, PowerShell &, POSIX
 *  assignments/env -u, or after known subfolder-resume/env-setup prefixes); path-shaped arguments
 *  cannot claim execution. */
export function findAgentExecutableIndex(
  tokens: readonly string[],
  shell: AgentStartupShell,
  isExecutable: (token: string) => boolean
): number {
  let commandPosition = true
  let statementCommand: string | null = null
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i]
    if (commandPosition) {
      if (isExecutable(token)) {
        return i
      }
      if (
        // NAME=value prefixes are POSIX/fish3.1+ syntax; Windows shells treat them as executable names.
        (isPosixStartupShell(shell) && POSIX_ENV_ASSIGNMENT.test(token)) ||
        (shell === 'powershell' && token === '&')
      ) {
        continue
      }
      if (isPosixStartupShell(shell) && token === 'env' && tokens[i + 1] === '-u') {
        let next = i + 1
        while (
          tokens[next] === '-u' &&
          tokens[next + 1] !== undefined &&
          ENV_VAR_NAME.test(tokens[next + 1])
        ) {
          next += 2
        }
        if (next > i + 1) {
          i = next - 1
          continue
        }
      }
      statementCommand = token
      if (
        shell === 'powershell' &&
        isKnownPrefixCommand(statementCommand, shell) &&
        token.endsWith(';')
      ) {
        statementCommand = null
        continue
      }
      commandPosition = false
      continue
    }
    if (
      token === '--' ||
      (isKnownPrefixCommand(statementCommand, shell) &&
        (token === '&&' ||
          token === ';' ||
          (shell === 'cmd' && token === '&') ||
          (shell === 'powershell' && token.endsWith(';'))))
    ) {
      commandPosition = true
      statementCommand = null
    }
  }
  return -1
}

/**
 * `command` with `quotedArgs` (already quoted for `shell`, led by a space) right after the agent's
 * executable, or after the `subcommand` that must follow it (`orca claude-teams`); null when that
 * can't be done safely: a wrapper or prefix the args might not reach, or a span whose shell parse
 * differs from Orca's.
 */
export function withArgsAfterAgentExecutable(
  command: string,
  shell: AgentStartupShell,
  findIndex: (tokens: readonly string[], shell: AgentStartupShell) => number,
  quotedArgs: string,
  subcommand?: string
): string | null {
  const { start, end: sliceEnd } = unwrapAgentCommandSlice(command, shell)
  const inner = command.slice(start, sliceEnd)
  const parsed = tokenizeStartupCommand(inner, shell)
  if (!parsed.ok) {
    return null
  }
  const index = findIndex(parsed.tokens, shell)
  if (
    index < 0 ||
    (subcommand !== undefined && parsed.tokens[index + 1] !== subcommand) ||
    parsed.tokens
      .slice(0, index)
      .some(
        (token, at) =>
          !(
            (shell === 'posix' && POSIX_ENV_ASSIGNMENT.test(token)) ||
            (shell === 'powershell' && at === 0 && token === '&')
          )
      )
  ) {
    return null
  }
  for (let i = 0; i <= parsed.tokens.length; i++) {
    const gapStart = i === 0 ? 0 : parsed.spans[i - 1].end
    const gapEnd = i === parsed.tokens.length ? inner.length : parsed.spans[i].start
    if (!/^[ \t]*$/.test(inner.slice(gapStart, gapEnd))) {
      return null
    }
    if (
      i < parsed.tokens.length &&
      parsed.spans[i].divergesFromShell &&
      !(shell === 'powershell' && i === 0 && parsed.tokens[i] === '&')
    ) {
      return null
    }
  }
  const spliceAt = start + parsed.spans[subcommand === undefined ? index : index + 1].end
  return `${command.slice(0, spliceAt)}${quotedArgs}${command.slice(spliceAt)}`
}
