import { planAgentCliArgsSuffix, type AgentStartupShell } from './tui-agent-startup-shell'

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
    if (planned.ok && planned.suffix && command.endsWith(` ${planned.suffix}`)) {
      return command.slice(0, -planned.suffix.length).trimEnd()
    }
  }
  return null
}
