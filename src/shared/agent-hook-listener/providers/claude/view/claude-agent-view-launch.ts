import { findClaudeExecutableIndex } from '../../../../agent-launch/startup/agent-resume-launch-command'
import { withArgsBeforeAgentTerminator } from '../../../../agent-launch/startup/agent-executable-args'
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
      findClaudeExecutableIndex,
      ` --plugin-dir ${quoteStartupArg(root, shell)}`,
      'claude'
    ) ?? command
  )
}
