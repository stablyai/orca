import { withClaudeAgentViewPlugin } from '../../../../shared/agent-hook-listener/providers/claude/view/claude-agent-view-launch'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import type { AgentStartupShell } from '../../../../shared/agent-launch/startup/tui-agent-startup-shell'
import { applyWorkspaceExtrasToTerminalLaunch } from '../../../agent-launch/terminal-launch-workspace-extras'
import type { PtySpawnLaunchOptionsInput } from './spawn-options-assembly'

/** Adds the Claude agent-view plugin, then the workspace's Topo MCP servers and Harness flow; merges their env into `env` in place. */
export async function withSpawnWorkspaceExtras(
  input: PtySpawnLaunchOptionsInput,
  launch: {
    launchAgent: TuiAgent | undefined
    command: string | undefined
    pluginDir: string | undefined
    env: Record<string, string>
    shell: AgentStartupShell
  }
): Promise<string | undefined> {
  const { launchAgent, pluginDir } = launch
  const command =
    pluginDir && launch.command
      ? withClaudeAgentViewPlugin(launch.command, pluginDir, launch.shell)
      : launch.command
  // These files live on this host, so relayed SSH or WSL guest launches cannot reach them.
  if (
    !launchAgent ||
    !command ||
    input.args.connectionId ||
    input.codexRuntime === 'wsl' ||
    input.preAdoptedStablePane
  ) {
    return command
  }
  const extras = await applyWorkspaceExtrasToTerminalLaunch({
    agent: launchAgent,
    settings: input.getSettings?.(),
    worktreeId: input.args.trustWorktreeId ?? input.args.worktreeId,
    store: input.store,
    paneKey: input.paneKey,
    cwd: input.cwd,
    command,
    env: launch.env,
    shell: launch.shell
  })
  Object.assign(launch.env, extras.env)
  return extras.command
}
