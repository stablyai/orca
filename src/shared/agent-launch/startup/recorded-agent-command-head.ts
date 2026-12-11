import { planAgentCliArgsSuffix, type AgentStartupShell } from './tui-agent-startup-shell'

/** The program of a command built as `<program> <agentArgs>`; null when it does not end with those args. */
export function recordedAgentCommandHead(
  command: string,
  agentArgs: string | null | undefined,
  shell: AgentStartupShell
): string | null {
  const planned = planAgentCliArgsSuffix(agentArgs, shell)
  return planned.ok && planned.suffix && command.endsWith(` ${planned.suffix}`)
    ? command.slice(0, -planned.suffix.length).trimEnd()
    : null
}
