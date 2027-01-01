import { agentArgTerminatorIndex } from '../../agent-session/options/launch/agent-session-option-agent-args'
import { getTuiAgentDetectCommands, TUI_AGENT_CONFIG } from '../catalog/tui-agent-config'
import type { TuiAgent } from '../catalog/tui-agent'
import {
  findAgentExecutableIndex,
  isAgentExecutableToken,
  unwrapAgentCommandSlice
} from './agent-executable-args'
import { startupProgramTokenIndex } from './powershell-call-operator'
import {
  quoteStartupArg,
  tokenizeStartupCommand,
  type AgentStartupShell
} from './tui-agent-startup-shell'

/** Tokens the agent parses as its own options, or null when a separator must not be added. */
function agentOptionTokens(
  agent: TuiAgent,
  launchCommand: string,
  agentArgs: string | null | undefined,
  shell: AgentStartupShell
): readonly string[] | null {
  // Why: the launch command carries the override, agentArgs and session args, so an override
  // that already ends options (`cursor-agent --`) gets no second `--`.
  // A renamed Step Code binary can follow a setup command with its own `--`.
  const step = agent === 'step.code' ? unwrapAgentCommandSlice(launchCommand, shell) : null
  const launch = tokenizeStartupCommand(
    step ? launchCommand.slice(step.start, step.end) : launchCommand,
    shell
  )
  if (launch.ok) {
    if (step) {
      return launch.tokens.slice(startupProgramTokenIndex(launch.tokens, shell) + 1)
    }
    const executables = getTuiAgentDetectCommands(TUI_AGENT_CONFIG[agent])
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
