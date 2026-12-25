import type { PreflightRuntimeContext } from '../../../preflight/preflight-runtime-target'
import { detectAgentCommandsOnHost } from '../../../preflight/agent-command-detection'
import {
  getTuiAgentDetectCommands,
  TUI_AGENT_CONFIG
} from '../../../../shared/agent-launch/catalog/tui-agent-config'
import {
  tokenizeStartupCommand,
  type AgentStartupShell
} from '../../../../shared/agent-launch/startup/tui-agent-startup-shell'
import { escapeRegex } from '../../../../shared/text/regex-escaping'
import type { TerminalCreateOptions } from './terminal-create-options'

export function isQoderLaunchAgent(
  agent: TerminalCreateOptions['launchAgent']
): agent is 'qoder' | 'qoder-cn' {
  return agent === 'qoder' || agent === 'qoder-cn'
}

/** A `;` a backtick escapes is text; an even run of backticks escapes only itself. */
function endsPowerShellStatement(typed: string): boolean {
  return /(?<!`)(?:``)*;$/.test(typed)
}

export async function resolveQoderTerminalCommand<
  T extends Pick<TerminalCreateOptions, 'launchAgent' | 'command' | 'launchConfig'>
>(
  options: T,
  host: {
    connectionId?: string | null
    context?: PreflightRuntimeContext
    shell: AgentStartupShell
  },
  detect = detectAgentCommandsOnHost
): Promise<T> {
  const { command } = options
  if (!isQoderLaunchAgent(options.launchAgent) || !command) {
    return options
  }
  const config = TUI_AGENT_CONFIG[options.launchAgent]
  const parsed = tokenizeStartupCommand(command, host.shell)
  // Explicit paths and configured recipes remain owned by the caller.
  if (!parsed.ok) {
    return options
  }
  // Read as typed: a quoted or escaped separator is an argument, and so is the word after it.
  const typed = parsed.spans.map(({ start, end }) => command.slice(start, end))
  const executableIndex = parsed.tokens.findIndex(
    (token, index) =>
      token === config.detectCmd &&
      (index === 0 ||
        typed[index - 1] === '&&' ||
        (parsed.tokens[0] === 'Set-Location' && endsPowerShellStatement(typed[index - 1])))
  )
  if (executableIndex === -1) {
    return options
  }
  const candidates = getTuiAgentDetectCommands(config)
  const found = await detect(candidates, host)
  const selected = candidates.find((candidate) => found.has(candidate))
  if (!selected || selected === parsed.tokens[executableIndex]) {
    return options
  }
  const first = parsed.spans[executableIndex]
  if (!first) {
    return options
  }
  const detectCmdPrefix = new RegExp(`^${escapeRegex(config.detectCmd)}(?=\\s|$)`)
  return {
    ...options,
    command: command.slice(0, first.start) + selected + command.slice(first.end),
    ...(options.launchConfig
      ? {
          launchConfig: {
            ...options.launchConfig,
            agentCommand: options.launchConfig.agentCommand?.replace(detectCmdPrefix, selected)
          }
        }
      : {})
  }
}
