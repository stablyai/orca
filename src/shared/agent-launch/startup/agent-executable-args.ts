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

/** Null unless the agent runs directly, behind only Orca's setup prefixes or env assignments. */
export function parseSafeAgentInvocation(
  command: string,
  shell: AgentStartupShell,
  findIndex: (tokens: readonly string[], shell: AgentStartupShell) => number,
  subcommand?: string
) {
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
  subcommand?: string
): string | null {
  const invocation = parseSafeAgentInvocation(command, shell, findIndex, subcommand)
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
