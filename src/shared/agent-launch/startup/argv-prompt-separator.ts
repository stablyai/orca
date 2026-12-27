import { agentArgTerminatorIndex } from '../../agent-session/options/launch/agent-session-option-agent-args'
import { resolveWrapperProbePrefixArgs } from '../catalog/agent-executable-identity'
import { getTuiAgentDetectCommands, TUI_AGENT_CONFIG } from '../catalog/tui-agent-config'
import type { TuiAgent } from '../catalog/tui-agent'
import { findAgentExecutableIndex, isAgentExecutableToken } from './agent-executable-args'
import {
  isPosixStartupShell,
  quoteStartupArg,
  tokenizeStartupCommand,
  type AgentStartupShell
} from './tui-agent-startup-shell'

const POSIX_ENV_ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/

function invocationStart(tokens: readonly string[], shell: AgentStartupShell): number | null {
  let start = 0
  if (isPosixStartupShell(shell)) {
    while (start < tokens.length && POSIX_ENV_ASSIGNMENT.test(tokens[start])) {
      start += 1
    }
  } else if (shell === 'powershell' && tokens[0] === '&') {
    start = 1
  }
  return tokens[start] ? start : null
}

function directInvocationArgs(
  tokens: readonly string[],
  shell: AgentStartupShell
): readonly string[] | null {
  const start = invocationStart(tokens, shell)
  return start === null ? null : tokens.slice(start + 1)
}

function wrapperAgentOptionTokens(
  tokens: readonly string[],
  shell: AgentStartupShell
): readonly string[] | null {
  const start = invocationStart(tokens, shell)
  if (start === null) {
    return null
  }
  const binary = tokens[start]
  const wrapperPrefix = resolveWrapperProbePrefixArgs(binary, tokens.slice(start + 1))
  return wrapperPrefix ? tokens.slice(start + 1 + wrapperPrefix.length) : null
}

/** Tokens the agent parses as its own options, or null when a separator must not be added. */
function agentOptionTokens(
  agent: TuiAgent,
  launchCommand: string,
  agentArgs: string | null | undefined,
  shell: AgentStartupShell
): readonly string[] | null {
  const executables = getTuiAgentDetectCommands(TUI_AGENT_CONFIG[agent])
  const launch = tokenizeStartupCommand(launchCommand, shell)
  if (launch.ok) {
    if (agent === 'step') {
      const wrapped = wrapperAgentOptionTokens(launch.tokens, shell)
      if (wrapped !== null) {
        return wrapped
      }
      const index = findAgentExecutableIndex(launch.tokens, shell, (token) =>
        isAgentExecutableToken(token, [agent])
      )
      if (index !== -1) {
        return launch.tokens.slice(index + 1)
      }
      const directArgs = directInvocationArgs(launch.tokens, shell)
      if (directArgs !== null) {
        return directArgs
      }
    }
    const index = findAgentExecutableIndex(launch.tokens, shell, (token) =>
      isAgentExecutableToken(token, executables)
    )
    if (index !== -1) {
      return launch.tokens.slice(index + 1)
    }
  }
  if (agent === 'claude') {
    // Why: a wrapper that is not literally claude (Happy) can append its own flags after the
    // forwarded args, and a `--` before them would turn those flags into the prompt.
    return null
  }
  // Why: a wrapper Orca can't see through (`npx @openai/codex`) still forwards the agentArgs.
  const parsed = tokenizeStartupCommand(agentArgs?.trim() ?? '', shell)
  return parsed.ok ? parsed.tokens : []
}

/** The text to put between an argv launch command and its prompt. */
export function argvPromptSeparator(
  agent: TuiAgent,
  launchCommand: string,
  agentArgs: string | null | undefined,
  shell: AgentStartupShell
): string {
  const separator = TUI_AGENT_CONFIG[agent].argvPromptSeparator
  if (!separator) {
    return ''
  }
  // Why: once options have ended, a second `--` becomes the prompt. A wrapper's own `--`
  // (`mise exec -- grok`) does not end the agent's options.
  const tokens = agentOptionTokens(agent, launchCommand, agentArgs, shell)
  if (!tokens || agentArgTerminatorIndex(agent, tokens) < tokens.length) {
    return ''
  }
  // Why: PowerShell drops a bare `--` before a function or .ps1 shim sees $args.
  return ` ${quoteStartupArg(separator, shell)}`
}
