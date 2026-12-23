import { withoutBlockedFullAccessSpawn } from '../../../../shared/agent-launch/permissions/agent-full-access-args'
import type { AgentStartupShell } from '../../../../shared/agent-launch/startup/tui-agent-startup-shell'
import type { PtySpawnOptions } from '../../../providers/pty/provider-contract'
import type { PtySpawnLaunchOptionsInput } from './spawn-options-assembly'

/** Every terminal launch ends here, after its waits, so a team rule that arrived meanwhile applies. */
export function applyFullAccessRuleToSpawn(
  launch: Pick<PtySpawnLaunchOptionsInput, 'codexRuntime'> & {
    args: { connectionId?: string | null }
  },
  spawnOptions: PtySpawnOptions,
  /** Edited in place: later steps share this object with the launch. */
  env: Record<string, string>,
  shell: AgentStartupShell
): void {
  const { launchAgent: agent } = spawnOptions
  if (!agent) {
    return
  }
  const remote = Boolean(launch.args.connectionId)
  const allowed = withoutBlockedFullAccessSpawn(
    { command: spawnOptions.command, env },
    {
      agent,
      platform: remote || launch.codexRuntime === 'wsl' ? 'linux' : process.platform,
      shell: remote ? 'posix' : shell
    }
  )
  if (allowed.command !== undefined) {
    spawnOptions.command = allowed.command
  }
  for (const name of Object.keys(env).filter((key) => !(key in allowed.env))) {
    delete env[name]
  }
}
