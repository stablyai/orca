import { getAgentLaunchExecutableName } from '../../../../shared/agent-launch/startup/agent-command-line-intent'
import { resolveSetupAgentSequenceLaunchCommand } from '../../../../shared/agent-launch/startup/setup-agent-sequencing'
import {
  choosesClaudePluginUpdates,
  hostChoosesClaudePluginUpdates
} from '../../../claude/configuration/claude-plugin-update-choice'
import type { PtySpawnOptions } from '../../../providers/pty/provider-contract'
import type { PtySpawnLaunchOptionsInput } from './spawn-options-assembly'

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
  { env, command }: Pick<PtySpawnOptions, 'env' | 'command'>,
  projectEnv: Readonly<Record<string, string>>
): Promise<void> {
  // The saved launch config holds the user's own variables, never Orca's updater override.
  const userEnv = input.args.launchConfig?.agentEnv
  if (
    env?.DISABLE_AUTOUPDATER !== '1' ||
    !userEnv ||
    !input.cwd ||
    input.preAdoptedStablePane ||
    input.args.connectionId ||
    input.codexRuntime === 'wsl' ||
    input.expectedWslDistro !== null
  ) {
    return
  }
  const launch = resolveSetupAgentSequenceLaunchCommand(env, command)
  if (
    /^(?:claude|orca(?:-dev|-ide)?)$/.test(getAgentLaunchExecutableName(launch)) &&
    !COMMAND_SETS_OWN_ENVIRONMENT.test(launch ?? '') &&
    !choosesClaudePluginUpdates(userEnv) &&
    !choosesClaudePluginUpdates(projectEnv) &&
    !choosesClaudePluginUpdates(env, true) &&
    !(await hostChoosesClaudePluginUpdates(env, input.cwd))
  ) {
    env.FORCE_AUTOUPDATE_PLUGINS = '1'
  }
}
