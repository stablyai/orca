// Unwraps Orca's known subfolder-resume prefixes (`cd ... &&`, `Set-Location ...;`, env setup)
// and trailing draft-cleanup suffixes around an agent invocation, tracking any `cd` directories.
import {
  isPosixStartupShell,
  tokenizeStartupCommand,
  type AgentStartupShell
} from './tui-agent-startup-shell'

const POSIX_ENV_ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/

const POSIX_DRAFT_CLEANUP_SUFFIX =
  /; command test -n "\$fish_pid" && set --erase -g ([A-Za-z_][A-Za-z0-9_]*(?: [A-Za-z_][A-Za-z0-9_]*)*); command test -z "\$fish_pid" && unset \1; true$/
const POWERSHELL_DRAFT_CLEANUP_SUFFIX =
  /(?:; Remove-Item Env:[A-Za-z_][A-Za-z0-9_]* -ErrorAction SilentlyContinue)+$/
const CMD_DRAFT_CLEANUP_SUFFIX = /(?: & set "[A-Za-z_][A-Za-z0-9_]*=")+$/

const DRAFT_CLEANUP_SUFFIX: Record<AgentStartupShell, RegExp> = {
  posix: POSIX_DRAFT_CLEANUP_SUFFIX,
  powershell: POWERSHELL_DRAFT_CLEANUP_SUFFIX,
  cmd: CMD_DRAFT_CLEANUP_SUFFIX
}

const ESCAPE_CHAR: Record<AgentStartupShell, string> = { posix: '\\', powershell: '`', cmd: '^' }

function scanShellTokenEnd(
  command: string,
  start: number,
  shell: AgentStartupShell,
  stop: RegExp,
  redirect = false
): number {
  let quote: "'" | '"' | null = null
  let i = start
  const esc = ESCAPE_CHAR[shell]
  while (i < command.length) {
    const ch = command[i]
    // Spaces inside a substitution must never become apparent CLI arguments.
    if (
      redirect &&
      quote !== "'" &&
      ((ch === '(' && !quote) ||
        (ch === '$' && ['(', '{', '['].includes(command[i + 1])) ||
        (ch === '`' && shell !== 'powershell'))
    ) {
      return -1
    }
    if (quote === null) {
      if (stop.test(ch)) {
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
  return quote === null ? i : -1
}

function consumeTokenPrefix(
  command: string,
  pos: number,
  shell: AgentStartupShell,
  lead: RegExp,
  sep: RegExp,
  stopAtSemicolon: boolean,
  accept: (token: string) => boolean = Boolean
): { end: number; token: string } | null {
  const leadMatch = lead.exec(command.slice(pos))
  if (!leadMatch) {
    return null
  }
  const argStart = pos + leadMatch[0].length
  const argEnd = scanShellTokenEnd(command, argStart, shell, stopAtSemicolon ? /[\s;]/ : /\s/)
  if (argEnd <= argStart) {
    return null
  }
  const parsed = tokenizeStartupCommand(command.slice(argStart, argEnd), shell)
  if (
    !parsed.ok ||
    parsed.tokens.length !== 1 ||
    parsed.spans[0].divergesFromShell ||
    !accept(parsed.tokens[0])
  ) {
    return null
  }
  const sepMatch = sep.exec(command.slice(argEnd))
  return sepMatch ? { end: argEnd + sepMatch[0].length, token: parsed.tokens[0] } : null
}

function redirectTargetEnd(
  command: string,
  offset: number,
  shell: AgentStartupShell,
  stop: RegExp
): number {
  let start = offset + 1
  if (command[start] === '&') {
    const fd = /^&(?:\d+|-)(?=$|[\s;&|<>])/.exec(command.slice(start))
    return fd ? start + fd[0].length : -1
  }
  if (command[offset] === '>' && command[start] === '>') {
    start++
  }
  while (command[start] === ' ' || command[start] === '\t') {
    start++
  }
  const end = scanShellTokenEnd(command, start, shell, stop, true)
  return end > start ? end : -1
}

/** Only consume a single startup file. Extra statements may prevent the agent from running. */
export function afterSourcedStartupFile(script: string): string {
  const prefix = consumeTokenPrefix(
    script,
    0,
    'posix',
    /^(?:source|\.)[ \t]+/,
    /^[ \t]*(?:&&|;)[ \t]*/,
    true,
    (file) => !!file && !file.startsWith('-') && !/[;&|<>()$`#\r\n]/.test(file)
  )
  return prefix ? script.slice(prefix.end) : script
}

/** Only a configured override can declare a setup chain before the agent. */
export function finalOverrideCommand(
  override: string,
  shell: AgentStartupShell
): string | undefined {
  const stop = shell === 'cmd' ? /[&|<>\r\n]/ : /[;#&|<>\r\n]/
  let start = 0
  while (start < override.length) {
    if (shell === 'powershell' && start && /^[ \t]*&[ \t]+/.test(override.slice(start))) {
      return override.slice(start).trimStart()
    }
    const end = scanShellTokenEnd(override, start, shell, stop, true)
    if (end <= start || !override.slice(start, end).trim()) {
      return undefined
    }
    if (end === override.length) {
      return start ? override.slice(start).trimStart() : undefined
    }
    if (override.startsWith('&&', end)) {
      start = end + 2
    } else if (override[end] === (shell === 'cmd' ? '&' : ';')) {
      start = end + 1
    } else {
      return undefined
    }
  }
  return undefined
}

/** Keep the first foreground invocation, including options that follow a diagnostic redirection. */
export function foregroundAgentCommand(command: string, shell: AgentStartupShell): string {
  const operators = shell === 'cmd' ? /[&|<>\r\n]/ : /[;&|<>\r\n]/
  if (!operators.test(command)) {
    return command
  }
  const stop = shell === 'cmd' ? /[ \t&|<>\r\n]/ : /[ \t;&|<>\r\n]/
  const words: string[] = []
  for (let pos = 0; pos < command.length;) {
    const end = scanShellTokenEnd(command, pos, shell, stop)
    if (end < 0) {
      return ''
    }
    const word = command.slice(pos, end)
    const op = command[end]
    if (op === '<' || op === '>') {
      // stdin and stdout must still belong to the terminal.
      if (!/^(?:[2-9]|[1-9]\d+)$/.test(word)) {
        return ''
      }
      pos = redirectTargetEnd(command, end, shell, stop)
      if (pos < 0) {
        return ''
      }
      continue
    }
    if (word) {
      words.push(word)
    }
    if (op && operators.test(op)) {
      if (
        (op === '|' && command[end + 1] !== '|') ||
        (op === '&' && command[end + 1] !== '&' && shell !== 'cmd')
      ) {
        return ''
      }
      break
    }
    pos = end + 1
  }
  return words.join(' ')
}

const isStaticSetupDir = (token: string, shell: AgentStartupShell): boolean =>
  token !== '' &&
  !token.startsWith('~') &&
  (shell === 'cmd'
    ? !/[%!]/.test(token)
    : (shell === 'powershell' || token !== '-') && !/[$`]/.test(token))

function nextSetupPrefix(
  command: string,
  pos: number,
  shell: AgentStartupShell
): { end: number; setupDir?: string; codexHome?: string | null } | null {
  const rest = command.slice(pos)
  if (isPosixStartupShell(shell)) {
    const envUnset = /^env(?:[ \t]+-u[ \t]+[A-Za-z_][A-Za-z0-9_]*)+[ \t]+/.exec(rest)
    if (envUnset) {
      return {
        end: pos + envUnset[0].length,
        ...(/\bCODEX_HOME\b/.test(envUnset[0]) && { codexHome: null })
      }
    }
    const cd = consumeTokenPrefix(command, pos, shell, /^cd[ \t]+/, /^[ \t]+&&[ \t]+/, false)
    if (cd) {
      return { end: cd.end, setupDir: cd.token }
    }
    if (!POSIX_ENV_ASSIGNMENT.test(rest)) {
      return null
    }
    const assigned = consumeTokenPrefix(command, pos, shell, /^/, /^[ \t]+/, false, () => true)
    return assigned && assigned.end < command.length ? envPrefix(assigned) : null
  }
  if (shell === 'powershell') {
    const clear =
      /^Remove-Item[ \t]+Env:[A-Za-z_][A-Za-z0-9_]*[ \t]+-ErrorAction[ \t]+SilentlyContinue;[ \t]+/.exec(
        rest
      )
    if (clear) {
      return {
        end: pos + clear[0].length,
        ...(/Env:CODEX_HOME\b/i.test(clear[0]) && { codexHome: null })
      }
    }
    const setLoc = consumeTokenPrefix(
      command,
      pos,
      shell,
      /^Set-Location[ \t]+-LiteralPath[ \t]+/,
      /^;[ \t]+/,
      true
    )
    if (setLoc) {
      return { end: setLoc.end, setupDir: setLoc.token }
    }
    const envSet = consumeTokenPrefix(
      command,
      pos,
      shell,
      /^\$env:[A-Za-z_][A-Za-z0-9_]*=/,
      /^;[ \t]+/,
      true,
      () => true
    )
    return (
      envSet && {
        end: envSet.end,
        ...(/^\$env:CODEX_HOME=/i.test(rest) && { codexHome: envSet.token })
      }
    )
  }
  const clear = /^set[ \t]+"[A-Za-z_][A-Za-z0-9_]*="[ \t]+&&?[ \t]+/i.exec(rest)
  if (clear) {
    return {
      end: pos + clear[0].length,
      ...(/"CODEX_HOME=/i.test(clear[0]) && { codexHome: null })
    }
  }
  const cd = consumeTokenPrefix(
    command,
    pos,
    shell,
    /^cd[ \t]+\/d[ \t]+/i,
    /^[ \t]+&&[ \t]+/,
    false
  )
  if (cd) {
    return { end: cd.end, setupDir: cd.token }
  }
  const envSet = consumeTokenPrefix(
    command,
    pos,
    shell,
    /^set[ \t]+/i,
    /^[ \t]+&&?[ \t]+/,
    false,
    (token) => POSIX_ENV_ASSIGNMENT.test(token)
  )
  return envSet && envPrefix(envSet, true)
}

function envPrefix({ end, token }: { end: number; token: string }, cmd = false) {
  const prefix = 'CODEX_HOME='
  const name = token.slice(0, prefix.length)
  return (cmd ? name.toUpperCase() : name) === prefix
    ? { end, codexHome: token.slice(prefix.length) }
    : { end }
}

export type UnwrappedAgentCommandSlice = {
  start: number
  end: number
  setupDirs: readonly string[]
  unsafeSetupDir: boolean
  codexHome?: string | null
}

/**
 * The `[start, end)` span of the agent invocation inside Orca's known subfolder-resume prefixes
 * (`cd ... &&`, `Set-Location ...;`, env setup) and trailing draft-cleanup suffixes.
 */
export function unwrapAgentCommandSlice(
  command: string,
  shell: AgentStartupShell
): UnwrappedAgentCommandSlice {
  const suffix = DRAFT_CLEANUP_SUFFIX[shell].exec(command)
  const end = suffix ? suffix.index : command.length
  const head = command.slice(0, end)
  const setupDirs: string[] = []
  let unsafeSetupDir = false
  let codexHome: string | null | undefined
  let start = 0
  while (start < end) {
    const next = nextSetupPrefix(head, start, shell)
    if (!next || next.end <= start) {
      break
    }
    if (next.setupDir !== undefined) {
      if (isStaticSetupDir(next.setupDir, shell)) {
        setupDirs.push(next.setupDir)
      } else {
        unsafeSetupDir = true
      }
    }
    if (next.codexHome !== undefined) {
      codexHome = next.codexHome
    }
    start = next.end
  }
  return start < end
    ? { start, end, setupDirs, unsafeSetupDir, ...(codexHome !== undefined && { codexHome }) }
    : { start: 0, end: command.length, setupDirs: [], unsafeSetupDir: false }
}
