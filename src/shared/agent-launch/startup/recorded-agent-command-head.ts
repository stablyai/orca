import {
  planAgentCliArgsSuffix,
  quoteStartupArg,
  tokenizeStartupCommand,
  type AgentStartupShell
} from './tui-agent-startup-shell'

/** The program of a command built as `<program> <agentArgs>`; null when it does not end with those args. */
export function recordedAgentCommandHead(
  command: string,
  agentArgs: string | null | undefined,
  shell: AgentStartupShell
): string | null {
  const planned = planAgentCliArgsSuffix(agentArgs, shell)
  const words = tokenizeStartupCommand(agentArgs?.trim() ?? '', shell)
  if (!planned.ok || !words.ok) {
    return null
  }
  // Commands recorded by older versions have a typed `~/` inside the quotes.
  const fullyQuoted = words.tokens.map((token) => quoteStartupArg(token, shell)).join(' ')
  const suffix = [planned.suffix, fullyQuoted].find((each) => each && command.endsWith(` ${each}`))
  return suffix ? command.slice(0, -suffix.length).trimEnd() : null
}
