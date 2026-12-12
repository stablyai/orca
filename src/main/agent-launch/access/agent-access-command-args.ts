import { extractAgentLaunchCommand } from '../../../shared/agent-launch/startup/agent-command-line-intent'
import { unwrapAgentCommandSlice } from '../../../shared/agent-launch/startup/agent-executable-args'
import {
  resolveStartupShell,
  tokenizeStartupCommand,
  type AgentStartupShell
} from '../../../shared/agent-launch/startup/tui-agent-startup-shell'

export function agentAccessCommandArgs(
  command: string | undefined,
  shell: AgentStartupShell = resolveStartupShell(process.platform)
): readonly string[] | null {
  if (!command) {
    return []
  }
  const extracted = extractAgentLaunchCommand(command)
  const slice = unwrapAgentCommandSlice(extracted, shell)
  const parsed = tokenizeStartupCommand(extracted.slice(slice.start, slice.end), shell)
  return parsed.ok &&
    !parsed.spans.some((span) => span.divergesFromShell || span.unquotedShellSyntax)
    ? parsed.tokens
    : null
}
