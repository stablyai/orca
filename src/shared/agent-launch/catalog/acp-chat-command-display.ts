import { NCA_MACOS_ACP, NCA_MACOS_CLI, NCA_MACOS_SERVER } from './nca'
import type { TuiAgent } from './tui-agent'

export type AcpChatCommandSpec = {
  readonly command: string
  readonly args: readonly string[]
}

// Single source for ACP specs with `ignoreAgentCommandSetting` so Settings cannot drift from launch.
export const ACP_CHAT_COMMAND_IGNORING_TERMINAL = {
  nca: { command: 'nca-acp', args: ['--session-scope', 'cwd'] },
  dsh: { command: 'dsh', args: ['--profile', 'acp'] },
  kiro: { command: 'kiro-cli', args: ['acp', '--agent-engine', 'v3', '--auth-method', 'cli'] }
} as const satisfies Partial<Record<TuiAgent, AcpChatCommandSpec>>

type AgentIgnoringTerminalCommand = keyof typeof ACP_CHAT_COMMAND_IGNORING_TERMINAL

function isAgentIgnoringTerminalCommand(agent: TuiAgent): agent is AgentIgnoringTerminalCommand {
  return Object.hasOwn(ACP_CHAT_COMMAND_IGNORING_TERMINAL, agent)
}

export function acpChatCommandIgnoringTerminal(
  agent: TuiAgent,
  defaultCmd?: string
): string | undefined {
  if (!isAgentIgnoringTerminalCommand(agent)) {
    return undefined
  }
  const { command, args } = ACP_CHAT_COMMAND_IGNORING_TERMINAL[agent]
  if (agent === 'nca' && defaultCmd === NCA_MACOS_CLI) {
    return [NCA_MACOS_ACP, ...args, '--server-bin', NCA_MACOS_SERVER].join(' ')
  }
  return [command, ...args].join(' ')
}
