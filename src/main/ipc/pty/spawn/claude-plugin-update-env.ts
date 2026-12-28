import { getAgentLaunchExecutableName } from '#shared/agent-launch/startup/agent-command-line-intent'
import {
  claudeResumeFolderLaunch,
  withClaudeResumeFolderEnv
} from '#shared/agent-launch/startup/claude-resume-folder'
import { resolveSetupAgentSequenceLaunchCommand } from '#shared/agent-launch/startup/setup-agent-sequencing'
import type { AgentStartupShell } from '#shared/agent-launch/startup/tui-agent-startup-shell'
import {
  choosesClaudePluginUpdates,
  hostChoosesClaudePluginUpdates
} from '../../../claude/configuration/claude-plugin-update-choice'
import type { PtySpawnOptions } from '../../../providers/pty/provider-contract'
import { isWslTerminalSpawn } from '../../../pty/host-env/wsl-terminal-spawn'
import type { PtySpawnLaunchOptionsInput } from './spawn-options-assembly'

function setsDisableAutoupdater(env: Readonly<Record<string, string>>): boolean {
  return Object.keys(env).some((key) => key.toUpperCase() === 'DISABLE_AUTOUPDATER')
}

// These assignments, or a settings file named on the line, can set what the host files do not show.
const COMMAND_SETS_OWN_ENVIRONMENT =
  /\b(?:DISABLE_AUTOUPDATER|DISABLE_UPDATES|CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC|FORCE_AUTOUPDATE_PLUGINS|CLAUDE_CONFIG_DIR)\b|--settings(?:=|\s+)(?!['"]?\{)/i

/**
 * Orca's DISABLE_AUTOUPDATER keeps Claude's update screen away but also stops its plugin updates,
 * which show no screen. Turn those back on, unless the user or their company chose otherwise.
 */
export async function keepClaudePluginUpdates(
  input: Pick<
    PtySpawnLaunchOptionsInput,
    'args' | 'cwd' | 'codexRuntime' | 'expectedWslDistro' | 'preAdoptedStablePane'
  >,
  { env, command, shellOverride }: Pick<PtySpawnOptions, 'env' | 'command' | 'shellOverride'>,
  projectEnv: Readonly<Record<string, string>>,
  shell: AgentStartupShell
): Promise<void> {
  // The saved launch config holds the user's own variables, never Orca's updater override.
  const userEnv = input.args.launchConfig?.agentEnv
  if (
    env?.DISABLE_AUTOUPDATER !== '1' ||
    !userEnv ||
    input.preAdoptedStablePane ||
    input.args.connectionId
  ) {
    return
  }
  if (
    input.codexRuntime === 'wsl' ||
    input.expectedWslDistro !== null ||
    (process.platform === 'win32' && isWslTerminalSpawn(shellOverride, input.cwd))
  ) {
    // Cannot read distro settings to add FORCE_AUTOUPDATE_PLUGINS safely, so drop Orca's override.
    if (
      process.platform === 'win32' &&
      (input.args.launchAgent === 'claude' || input.args.launchAgent === 'claude-agent-teams') &&
      !setsDisableAutoupdater(userEnv) &&
      !setsDisableAutoupdater(projectEnv)
    ) {
      delete env.DISABLE_AUTOUPDATER
    }
    return
  }
  if (!input.cwd) {
    return
  }
  const line = resolveSetupAgentSequenceLaunchCommand(env, command) ?? ''
  // hostChoosesClaudePluginUpdates reads the folder a resume names, so those words hide no choice.
  const folder = claudeResumeFolderLaunch(line, shell)
  const launch = folder ? line.slice(0, folder.wordsStart) + line.slice(folder.claudeStart) : line
  if (
    /^(?:claude|orca(?:-dev|-ide)?)$/.test(getAgentLaunchExecutableName(launch)) &&
    !COMMAND_SETS_OWN_ENVIRONMENT.test(launch) &&
    !choosesClaudePluginUpdates(userEnv) &&
    !choosesClaudePluginUpdates(projectEnv) &&
    !choosesClaudePluginUpdates(env, true) &&
    !(await hostChoosesClaudePluginUpdates(withClaudeResumeFolderEnv(env, line, shell), input.cwd))
  ) {
    env.FORCE_AUTOUPDATE_PLUGINS = '1'
  }
}
