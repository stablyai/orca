import { getAppEnvironment, hasAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { getBundledLauncherPath } from '../../cli/packaged-assets/bundled-cli-launcher-path'
import { DEV_COMMAND_NAME } from '../../cli/installation/cli-install-constants'
import { join } from 'node:path'
import { processEnvWithoutAgentSession } from '../../../shared/agent-launch/startup/parent-agent-session-env'
import { antigravityUserHome } from '../antigravity-chat-user-skills'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'
import {
  agyProfileRoutingEnabled,
  resolveAgyProfileLaunch,
  selectedAgyProfile
} from './agy-profile-launch'

export async function managedAgyHeadlessLaunch(
  command: string,
  args: string[],
  env = processEnvWithoutAgentSession(),
  signal?: AbortSignal
) {
  if (!agyProfileRoutingEnabled()) {
    return null
  }
  const data = getProfileUserDataPath()
  const profile = await selectedAgyProfile(data, antigravityUserHome(env))
  if (!profile) {
    return null
  }
  const pin = `id:${profile.accountId}`
  if (process.platform !== 'win32' && hasAppEnvironment()) {
    const app = getAppEnvironment()
    const launcher =
      app.getCliLauncherPath?.() ??
      (app.isPackaged()
        ? process.resourcesPath && getBundledLauncherPath(process.platform, process.resourcesPath)
        : join(data, 'cli', 'bin', DEV_COMMAND_NAME))
    if (launcher) {
      env = { ...env, ORCA_AGY_LAUNCHER: launcher }
    }
  }
  return resolveAgyProfileLaunch(data, pin, args, env, command, signal)
}
