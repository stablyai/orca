import {
  tokenizeStartupCommand,
  type AgentStartupShell
} from '../../../shared/agent-launch/startup/tui-agent-startup-shell'

export function claudeTerminalCommandExecutable(
  raw: string | undefined,
  shell: AgentStartupShell
): string | undefined {
  if (raw === undefined) {
    return undefined
  }
  let quote: string | undefined
  let end = raw.length
  for (let index = 0; index < raw.length; index++) {
    const char = raw[index]
    if (char === '\\' && quote !== "'") {
      index++
    } else if (quote) {
      if (char === quote) {
        quote = undefined
      }
    } else if (char === "'" || char === '"') {
      quote = char
    } else if (';&|<>'.includes(char)) {
      end = index
      break
    }
  }
  const parsed = tokenizeStartupCommand(raw.slice(0, end), shell)
  return parsed.ok && parsed.tokens.length === 1 && !parsed.spans[0].divergesFromShell
    ? parsed.tokens[0]
    : undefined
}
