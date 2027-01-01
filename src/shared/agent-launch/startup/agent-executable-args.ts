// Launch-only args spliced into an agent's startup command (after its executable, or after its own
// options before `--`), so a prompt, a `--` or a resume selector keeps its meaning.
import {
  isPosixStartupShell,
  tokenizeStartupCommand,
  type AgentStartupShell
} from './tui-agent-startup-shell'
import { unwrapAgentCommandSlice } from './agent-command-setup-prefix'
import type { AgentType } from '../../agent-status/contracts/agent-status-types'
import { agentArgTerminatorIndex } from '../../agent-session/options/launch/agent-session-option-agent-args'
export {
  unwrapAgentCommandSlice,
  type UnwrappedAgentCommandSlice
} from './agent-command-setup-prefix'

const ENV_VAR_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/
const POSIX_ENV_ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/

/** An executable token for `names` (a path, or with a Windows launcher extension). */
export function isAgentExecutableToken(token: string, names: readonly string[]): boolean {
  const base = (token.split(/[\\/]/).pop() ?? '').toLowerCase()
  const stem = base.replace(/\.(exe|cmd|bat|ps1)$/, '')
  return names.includes(stem)
}

/** Existing callers recognize `env -u NAME` only; broader env forms stay behind the opt-in. */
function legacyPosixEnvUnsetEnd(tokens: readonly string[], start: number): number | null {
  let index = start + 1
  while (tokens[index] === '-u' && ENV_VAR_NAME.test(tokens[index + 1] ?? '')) {
    index += 2
  }
  return index > start + 1 ? index : null
}

function posixEnvPrefixEnd(tokens: readonly string[], start: number): number | null {
  if (tokens[start] !== 'env') {
    return null
  }
  let index = start + 1
  while (index < tokens.length) {
    const token = tokens[index]
    if (token === '--') {
      return index + 1
    }
    if (token === '-u' || token === '--unset') {
      if (!ENV_VAR_NAME.test(tokens[index + 1] ?? '')) {
        return null
      }
      index += 2
      continue
    }
    if (
      token === '-i' ||
      token === '-0' ||
      token === '--ignore-environment' ||
      token === '--null' ||
      POSIX_ENV_ASSIGNMENT.test(token)
    ) {
      index += 1
      continue
    }
    return index
  }
  return index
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
  isExecutable: (token: string) => boolean,
  options?: { allowPosixEnvPrefix?: boolean }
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
      if (isPosixStartupShell(shell) && token === 'env') {
        const next =
          options?.allowPosixEnvPrefix === true
            ? posixEnvPrefixEnd(tokens, i)
            : legacyPosixEnvUnsetEnd(tokens, i)
        if (next !== null && next > i) {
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

/** Null unless the agent runs directly, behind only Orca's setup prefixes or env assignments. */
export function parseSafeAgentInvocation(
  command: string,
  shell: AgentStartupShell,
  findIndex: (tokens: readonly string[], shell: AgentStartupShell) => number,
  subcommand?: string,
  allowPosixEnvPrefix = false
) {
  const { start, end: sliceEnd } = unwrapAgentCommandSlice(command, shell, {
    preservePosixEnvPrefix: allowPosixEnvPrefix && shell === 'posix'
  })
  const inner = command.slice(start, sliceEnd)
  const parsed = tokenizeStartupCommand(inner, shell)
  if (!parsed.ok) {
    return null
  }
  const index = findIndex(parsed.tokens, shell)
  let prefixAt = 0
  let safePrefix =
    index >= 0 && (subcommand === undefined || parsed.tokens[index + 1] === subcommand)
  while (safePrefix && prefixAt < index) {
    if (allowPosixEnvPrefix && shell === 'posix' && parsed.tokens[prefixAt] === 'env') {
      const end = posixEnvPrefixEnd(parsed.tokens, prefixAt)
      if (end === null || end > index) {
        safePrefix = false
      } else {
        prefixAt = end
      }
    } else if (shell === 'posix' && POSIX_ENV_ASSIGNMENT.test(parsed.tokens[prefixAt] ?? '')) {
      prefixAt += 1
    } else if (shell === 'powershell' && prefixAt === 0 && parsed.tokens[prefixAt] === '&') {
      prefixAt += 1
    } else {
      safePrefix = false
    }
  }
  if (!safePrefix || index < 0) {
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
  return { start, inner, parsed, head: subcommand === undefined ? index : index + 1 }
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
  const invocation = parseSafeAgentInvocation(command, shell, findIndex, subcommand)
  if (!invocation) {
    return null
  }
  const spliceAt = invocation.start + invocation.parsed.spans[invocation.head].end
  return `${command.slice(0, spliceAt)}${quotedArgs}${command.slice(spliceAt)}`
}

/**
 * `command` with `quotedArgs` (already quoted for `shell`, led by a space) after the args the
 * launch already gives the agent (or the `subcommand` that must follow it), before `agent`'s `--`
 * option terminator. Where that spot can't be known statically (an arg the shell expands, a
 * PowerShell `--%`, or options ending on one still missing its value) they go right after the
 * executable instead; null only where `withArgsAfterAgentExecutable` is null.
 */
export function withArgsBeforeAgentTerminator(
  command: string,
  shell: AgentStartupShell,
  findIndex: (tokens: readonly string[], shell: AgentStartupShell) => number,
  quotedArgs: string,
  agent: AgentType,
  subcommand?: string,
  allowPosixEnvPrefix = false
): string | null {
  const invocation = parseSafeAgentInvocation(
    command,
    shell,
    findIndex,
    subcommand,
    allowPosixEnvPrefix
  )
  if (!invocation) {
    return null
  }
  const { start, inner, parsed, head } = invocation
  // The appended `--` ends the scan, so landing past it means a value-taking option has no value.
  const terminator = agentArgTerminatorIndex(agent, [...parsed.tokens, '--'], head + 1)
  const isStatic =
    terminator <= parsed.tokens.length &&
    parsed.spans.slice(head + 1, terminator).every((span) => !span.shellExpands) &&
    !(
      shell === 'powershell' &&
      parsed.spans.slice(head + 1).some((span) => inner.slice(span.start, span.end) === '--%')
    )
  const spliceAt = start + parsed.spans[isStatic ? terminator - 1 : head].end
  return `${command.slice(0, spliceAt)}${quotedArgs}${command.slice(spliceAt)}`
}
