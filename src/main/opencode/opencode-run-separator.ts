import {
  quoteStartupArg,
  tokenizeStartupCommand,
  type AgentStartupShell
} from '../../shared/agent-launch/startup/tui-agent-startup-shell'
import type { OpenCodeCliCapabilities } from '../../shared/agent-launch/startup/opencode-cli-version'
import { findOpenCodeRunCommand } from '../../shared/agent-status/process/opencode-headless-command'

/**
 * Align OpenCode run's prompt separator with the probed CLI version: an `opencode` binary can be 2.x,
 * so the launch planner cannot tell the two by name.
 */
export function adjustOpenCodeRunPromptSeparator(
  command: string,
  shell: AgentStartupShell,
  pluginApi: OpenCodeCliCapabilities['pluginApi']
): string {
  if (pluginApi !== 'v1' && pluginApi !== 'v2') {
    return command
  }
  const parsed = tokenizeStartupCommand(command, shell)
  if (!parsed.ok) {
    return command
  }
  const separatorIndex = findOpenCodeRunCommand(parsed.tokens, shell)?.messageSeparatorIndex
  if (separatorIndex === null || separatorIndex === undefined) {
    return command
  }
  const span = parsed.spans[separatorIndex]
  if (!span || span.divergesFromShell || parsed.tokens[separatorIndex] !== '--') {
    return command
  }
  if (pluginApi === 'v2') {
    // Why: OpenCode 2 strands a `--` on its root command, so the message must stay a bare operand.
    const head = command.slice(0, span.start).trimEnd()
    const tail = command.slice(span.end).trimStart()
    return tail ? `${head} ${tail}` : head
  }
  // Why: PowerShell drops an unquoted `--` before a shim, and then a prompt starting with `-` reads as flags.
  if (shell !== 'powershell') {
    return command
  }
  const quoted = quoteStartupArg('--', shell)
  return command.slice(span.start, span.end) === quoted
    ? command
    : `${command.slice(0, span.start)}${quoted}${command.slice(span.end)}`
}
