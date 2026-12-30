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
// `try { $env:NAME='1'; <launch> } finally { Remove-Item Env:NAME ... }`: env for one launch only.
const POWERSHELL_TRY_PREFIX = /^try \{ /
const POWERSHELL_FINALLY_SUFFIX =
  / \} finally \{ Remove-Item Env:[A-Za-z_][A-Za-z0-9_]* -ErrorAction SilentlyContinue \}$/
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
): { end: number; token: string } | null {
  const leadMatch = lead.exec(command.slice(pos))
  if (!leadMatch) {
    return null
  }
  const argStart = pos + leadMatch[0].length
  const argEnd = scanShellTokenEnd(command, argStart, shell, stopAtSemicolon)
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
): { end: number; setupDir?: string } | null {
  const rest = command.slice(pos)
  if (isPosixStartupShell(shell)) {
    const envUnset = /^env(?:[ \t]+-u[ \t]+[A-Za-z_][A-Za-z0-9_]*)+[ \t]+/.exec(rest)
    if (envUnset) {
      return { end: pos + envUnset[0].length }
    }
    const cd = consumeTokenPrefix(command, pos, shell, /^cd[ \t]+/, /^[ \t]+&&[ \t]+/, false)
    if (cd) {
      return { end: cd.end, setupDir: cd.token }
    }
    if (!POSIX_ENV_ASSIGNMENT.test(rest)) {
      return null
    }
    const assigned = consumeTokenPrefix(command, pos, shell, /^/, /^[ \t]+/, false, () => true)
    return assigned && assigned.end < command.length ? { end: assigned.end } : null
  }
  if (shell === 'powershell') {
    const clear =
      /^Remove-Item[ \t]+Env:[A-Za-z_][A-Za-z0-9_]*[ \t]+-ErrorAction[ \t]+SilentlyContinue;[ \t]+/.exec(
        rest
      )
    if (clear) {
      return { end: pos + clear[0].length }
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
    return envSet ? { end: envSet.end } : null
  }
  const clear = /^set[ \t]+"[A-Za-z_][A-Za-z0-9_]*="[ \t]+&&?[ \t]+/i.exec(rest)
  if (clear) {
    return { end: pos + clear[0].length }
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
  return envSet ? { end: envSet.end } : null
}

export type UnwrappedAgentCommandSlice = {
  start: number
  end: number
  setupDirs: readonly string[]
  unsafeSetupDir: boolean
}

/**
 * The `[start, end)` span of the agent invocation inside Orca's known subfolder-resume prefixes
 * (`cd ... &&`, `Set-Location ...;`, env setup) and trailing draft-cleanup suffixes.
 */
export function unwrapAgentCommandSlice(
  command: string,
  shell: AgentStartupShell
): UnwrappedAgentCommandSlice {
  const finallySuffix = shell === 'powershell' ? POWERSHELL_FINALLY_SUFFIX.exec(command) : null
  const suffix = finallySuffix ?? DRAFT_CLEANUP_SUFFIX[shell].exec(command)
  const end = suffix ? suffix.index : command.length
  const head = command.slice(0, end)
  const setupDirs: string[] = []
  let unsafeSetupDir = false
  let insideTry = false
  let start = 0
  while (start < end) {
    const tryPrefix =
      finallySuffix && !insideTry ? POWERSHELL_TRY_PREFIX.exec(head.slice(start)) : null
    if (tryPrefix) {
      insideTry = true
      start += tryPrefix[0].length
      continue
    }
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
    start = next.end
  }
  return start < end && insideTry === Boolean(finallySuffix)
    ? { start, end, setupDirs, unsafeSetupDir }
    : { start: 0, end: command.length, setupDirs: [], unsafeSetupDir: false }
}
