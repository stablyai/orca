import {
  blockedInheritedFullAccessEnv,
  withoutBlockedFullAccessSpawn
} from '../../../../shared/agent-launch/permissions/agent-full-access-args'
import { permissionEnvNameMatches } from '../../../../shared/agent-launch/permissions/agent-permission-env'
import { SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV } from '../../../../shared/agent-launch/startup/setup-agent-sequencing'
import type { AgentStartupShell } from '../../../../shared/agent-launch/startup/tui-agent-startup-shell'
import type { PtySpawnOptions } from '../../../providers/pty/provider-contract'
import type { PtySpawnLaunchOptionsInput } from './spawn-options-assembly'

/** Every terminal launch ends here, after its waits, so a team rule that arrived meanwhile applies.
 *  Edits the options and their environment in place: later steps share both with the launch. */
export function applyFullAccessRuleToSpawn(
  launch: Pick<PtySpawnLaunchOptionsInput, 'codexRuntime'> & {
    args: { connectionId?: string | null }
  },
  spawnOptions: PtySpawnOptions,
  shell: AgentStartupShell
): void {
  const { launchAgent: agent, env = {} } = spawnOptions
  if (!agent) {
    return
  }
  const remote = Boolean(launch.args.connectionId)
  const context = {
    agent,
    platform: remote || launch.codexRuntime === 'wsl' ? ('linux' as const) : process.platform,
    shell: remote ? ('posix' as const) : shell
  }
  const allowed = withoutBlockedFullAccessSpawn({ command: spawnOptions.command, env }, context)
  if (allowed.command !== undefined) {
    spawnOptions.command = allowed.command
  }
  for (const name of Object.keys(env).filter((key) => !(key in allowed.env))) {
    delete env[name]
  }
  // A launch that waits for the setup script carries its real command here.
  const sequenced = env[SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV]
  if (sequenced) {
    env[SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV] =
      withoutBlockedFullAccessSpawn({ command: sequenced }, context).command ?? sequenced
  }
  if (remote) {
    return
  }
  const inherited = blockedInheritedFullAccessEnv(agent, process.env).filter(
    (grant) =>
      !Object.keys(env).some((name) => permissionEnvNameMatches(name, grant, context.platform))
  )
  if (inherited.length) {
    spawnOptions.envToDelete = [...new Set([...(spawnOptions.envToDelete ?? []), ...inherited])]
  }
}
