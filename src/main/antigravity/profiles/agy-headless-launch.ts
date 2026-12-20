import { agyProfileRoutingEnabled } from '../../../shared/shell/launch/agents/agy-shell-function'
import { getAppEnvironment, hasAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { getBundledLauncherPath } from '../../cli/packaged-assets/bundled-cli-launcher-path'
import { DEV_COMMAND_NAME } from '../../cli/installation/cli-install-constants'
import { join } from 'node:path'
import { processEnvWithoutAgentSession } from '../../../shared/agent-launch/startup/parent-agent-session-env'
import { antigravityUserHome } from '../antigravity-chat-user-skills'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'
import { resolveAgyProfileLaunch, selectedAgyProfile } from './agy-profile-launch'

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
  let pin = env.ORCA_AGY_PIN
  if (pin === undefined) {
    const profile = await selectedAgyProfile(data, antigravityUserHome(env))
    if (!profile) {
      return null
    }
    pin = `id:${profile.accountId}`
  }
  const launcher = env.ORCA_AGY_LAUNCHER ?? appAgyLauncher(data)
  if (launcher) {
    env = { ...env, ORCA_AGY_LAUNCHER: launcher }
  }
  return resolveAgyProfileLaunch(data, pin, args, env, command, signal)
}

export function appAgyLauncher(data: string) {
  if (!hasAppEnvironment()) {
    return null
  }
  const app = getAppEnvironment()
  return (
    app.getCliLauncherPath?.() ??
    (app.isPackaged()
      ? process.resourcesPath && getBundledLauncherPath(process.platform, process.resourcesPath)
      : process.platform === 'win32'
        ? null
        : join(data, 'cli', 'bin', DEV_COMMAND_NAME))
  )
}
