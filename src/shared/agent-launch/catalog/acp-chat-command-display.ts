import type { TuiAgent } from './tui-agent'

// Agents whose ACP chat ignores the terminal Command setting; a main-process test keeps this in
// step with `ignoreAgentCommandSetting` in the ACP launch specs.
export const ACP_CHAT_COMMAND_IGNORING_TERMINAL_BY_AGENT: ReadonlyMap<TuiAgent, string> = new Map([
  ['dsh', 'dsh --profile acp'],
  ['antigravity', 'agy acp'],
  ['kiro', 'kiro-cli acp --agent-engine v3 --auth-method cli']
])
