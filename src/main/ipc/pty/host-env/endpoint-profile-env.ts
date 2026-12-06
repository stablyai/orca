import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import { getAgentLaunchExecutableName } from '../../../../shared/agent-launch/startup/agent-command-line-intent'
import { overlayEnvironmentVariables } from '../../../../shared/shell/launch/environment-overlay'
import {
  endpointProfileLaunchEnv,
  type EndpointProfileLaunchSettings
} from '../../../endpoint-profiles/endpoint-profile-launch-env'

/** Points a terminal launch of Qwen Code at the selected endpoint profile's managed config folder. */
export async function applyEndpointProfileEnvironment(
  env: Record<string, string>,
  options: {
    launchAgent?: TuiAgent
    launchCommand?: string
    isWsl?: boolean
    settings: EndpointProfileLaunchSettings | undefined
  }
): Promise<void> {
  const agent = options.launchAgent ?? getAgentLaunchExecutableName(options.launchCommand)
  // A WSL guest cannot read this host's managed folder path.
  if (options.isWsl || (agent !== 'qwen-code' && agent !== 'qwen')) {
    return
  }
  const { env: profileEnv, notice } = await endpointProfileLaunchEnv(
    'qwen-code',
    options.settings,
    { env }
  )
  if (notice) {
    console.warn(`[endpoint-profiles] ${notice}`)
  }
  if (Object.keys(profileEnv).length === 0) {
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
