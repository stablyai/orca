import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import { getAgentLaunchExecutableName } from '#shared/agent-launch/startup/agent-command-line-intent'
import { overlayEnvironmentVariables } from '#shared/shell/launch/environment-overlay'
import {
  endpointProfileLaunchEnv,
  type EndpointProfileLaunchSettings
} from '../../endpoint-profiles/endpoint-profile-launch-env'
import { recordEndpointProfileTerminalLaunch } from '../../endpoint-profiles/endpoint-profile-session-binding'

/** Points a terminal launch of Qwen Code or Claude Code at the selected endpoint profile. */
export async function applyEndpointProfileEnvironment(
  env: Record<string, string>,
  options: {
    launchAgent?: TuiAgent
    launchCommand?: string
    isWsl?: boolean
    settings: EndpointProfileLaunchSettings | undefined
    /** Records which profile's key this terminal holds, so automations stop prompting it once closed. */
    ptyId?: string
  }
): Promise<void> {
  const agent = options.launchAgent ?? getAgentLaunchExecutableName(options.launchCommand)
  const profileAgent =
    agent === 'qwen-code' || agent === 'qwen' ? 'qwen-code' : agent === 'claude' ? 'claude' : null
  // A WSL guest cannot read this host's managed folder path.
  if (options.isWsl || !profileAgent) {
    return
  }
  const {
    env: profileEnv,
    notice,
    profile
  } = await endpointProfileLaunchEnv(profileAgent, options.settings, { env })
  if (notice) {
    console.warn(`[endpoint-profiles] ${notice}`)
  }
  const keyed = Object.keys(profileEnv).length > 0
  if (options.ptyId) {
    try {
      await recordEndpointProfileTerminalLaunch(options.ptyId, keyed ? (profile?.id ?? null) : null)
    } catch (error) {
      console.warn('[endpoint-profiles] the terminal launches without its profile key', error)
      return
    }
  }
  if (!keyed) {
    return
  }
  const next = overlayEnvironmentVariables(env, profileEnv, process.platform)
  for (const key of Object.keys(env)) {
    if (!(key in next)) {
      delete env[key]
    }
  }
  Object.assign(env, next)
}
