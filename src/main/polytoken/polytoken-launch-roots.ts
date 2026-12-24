import { homedir } from 'node:os'
import { join } from 'node:path'
import {
  resolveTuiAgentLaunchEnv,
  type AgentLaunchProfileSettings
} from '../../shared/agent-launch/choices/tui-agent-launch-defaults'
import {
  polytokenHostProfile,
  resolvePolytokenHookDirectory
} from '../agent-hooks/installation/agent-home-login-shell'

// The guest only needs these paths, never the rest of the launch environment.
export function polytokenLaunchRoots(settings?: AgentLaunchProfileSettings | null) {
  const { POLYTOKEN_CONFIG_PATH, XDG_CONFIG_HOME } = resolveTuiAgentLaunchEnv(
    'polytoken',
    settings,
    'linux'
  )
  return { POLYTOKEN_CONFIG_PATH, XDG_CONFIG_HOME }
}

export function localPolytokenHookPath(settings?: AgentLaunchProfileSettings): string | null {
  const root = resolvePolytokenHookDirectory(
    polytokenHostProfile(),
    polytokenLaunchRoots(settings),
    homedir()
  )
  return root ? join(root, 'hooks.json') : null
}
