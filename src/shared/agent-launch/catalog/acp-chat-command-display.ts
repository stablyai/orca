import type { TuiAgent } from './tui-agent'

export type AcpChatCommandSpec = {
  readonly command: string
  readonly args: readonly string[]
}

// Single source for ACP specs with `ignoreAgentCommandSetting` so Settings cannot drift from launch.
export const ACP_CHAT_COMMAND_IGNORING_TERMINAL = {
  'mistral-vibe': { command: 'vibe-app-server', args: [] },
  dsh: { command: 'dsh', args: ['--profile', 'acp'] },
  antigravity: { command: 'agy', args: ['acp'] },
  kiro: { command: 'kiro-cli', args: ['acp', '--agent-engine', 'v3', '--auth-method', 'cli'] }
} as const satisfies Partial<Record<TuiAgent, AcpChatCommandSpec>>

type AgentIgnoringTerminalCommand = keyof typeof ACP_CHAT_COMMAND_IGNORING_TERMINAL

function isAgentIgnoringTerminalCommand(agent: TuiAgent): agent is AgentIgnoringTerminalCommand {
  return Object.hasOwn(ACP_CHAT_COMMAND_IGNORING_TERMINAL, agent)
}

export function acpChatCommandIgnoringTerminal(agent: TuiAgent): string | undefined {
  if (!isAgentIgnoringTerminalCommand(agent)) {
    return undefined
  }
  const { command, args } = ACP_CHAT_COMMAND_IGNORING_TERMINAL[agent]
  return [command, ...args].join(' ')
}
