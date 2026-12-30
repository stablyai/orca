import {
  planAgentCliArgsSuffix,
  quoteStartupArg,
  tokenizeStartupCommand,
  type AgentStartupShell
} from './tui-agent-startup-shell'

/** Older versions dropped every backslash inside double quotes; their recorded commands lack them. */
function withoutLiteralQuotedBackslashes(agentArgs: string): string {
  return agentArgs.replace(/\\.|'[^']*'|"(?:\\.|[^"\\])*"/gs, (part) =>
    part.startsWith('"')
      ? part.replace(/\\([$`"\\])|\\/g, (escape, kept) => (kept ? escape : ''))
      : part
  )
}

/** The program of a command built as `<program> <agentArgs>`; null when it does not end with those args. */
export function recordedAgentCommandHead(
  command: string,
  agentArgs: string | null | undefined,
  shell: AgentStartupShell
): string | null {
  const readings = [agentArgs]
  if (shell === 'posix' && agentArgs) {
    readings.push(withoutLiteralQuotedBackslashes(agentArgs))
  }
  for (const reading of readings) {
    const planned = planAgentCliArgsSuffix(reading, shell)
    const words = tokenizeStartupCommand(reading?.trim() ?? '', shell)
    if (!planned.ok || !words.ok) {
      continue
    }
    // Commands recorded by older versions have a typed `~/` inside the quotes.
    const fullyQuoted = words.tokens.map((token) => quoteStartupArg(token, shell)).join(' ')
    const suffix = [planned.suffix, fullyQuoted].find(
      (each) => each && command.endsWith(` ${each}`)
    )
    if (suffix) {
      return command.slice(0, -suffix.length).trimEnd()
    }
  }
  return null
}
