import { findClaudeExecutableIndex } from '../../../../agent-launch/startup/agent-resume-launch-command'
import { withArgsBeforeAgentTerminator } from '../../../../agent-launch/startup/agent-executable-args'
import { classifyClaudeArgv } from '../../../../agent-status/title/claude-cli-argv-classification'
import {
  quoteStartupArg,
  type AgentStartupShell
} from '../../../../agent-launch/startup/tui-agent-startup-shell'

/** Claude Code can refuse to start when an option follows a path under `Application Support`
 *  (#69344), so the plugin path goes after every option the launch already has. */
export function withClaudeAgentViewPlugin(
  command: string,
  root: string,
  shell: AgentStartupShell
): string {
  return (
    withArgsBeforeAgentTerminator(
      command,
      shell,
      findClaudeSessionExecutableIndex,
      ` --plugin-dir ${quoteStartupArg(root, shell)}`,
      'claude'
    ) ?? command
  )
}

/** -1 for subcommands like `claude auth login`, which reject the root-only --plugin-dir (#74369). */
function findClaudeSessionExecutableIndex(
  tokens: readonly string[],
  shell: AgentStartupShell
): number {
  const head = findClaudeExecutableIndex(tokens, shell)
  return head >= 0 && classifyClaudeArgv(tokens.slice(head + 1)) === 'non-session-subcommand'
    ? -1
    : head
}
