import { existsSync } from 'node:fs'
import {
  resolveTuiAgentLaunchEnv,
  type AgentLaunchProfileSettings
} from '#shared/agent-launch/choices/tui-agent-launch-defaults'
import { resolveOpenCodeConfigDirectory } from '#shared/agent-launch/plugins/opencode/opencode-config-directory'
import { openCodeHookService, openCode2HookService } from '../../opencode/status-hooks/hook-service'
import {
  getDefaultPiAgentDir,
  piTitlebarExtensionService
} from '../../pi/managed-extensions/titlebar-extension-service'
import {
  resolvePiAgentSourceDir,
  resolveOpenCodeSourceConfigDir
} from '../../pty/host-env/pi-agent'
import { readSessionShellStartupEnvVar } from '../../pty/shell-startup/shell-startup-env'
import type { PluginHookAgent } from './plugin-hook-directories'

export function installPluginAgentHome(
  agent: PluginHookAgent,
  settings: AgentLaunchProfileSettings | null
) {
  const env = resolveTuiAgentLaunchEnv(agent, settings)
  if (agent === 'opencode' || agent === 'opencode2') {
    const service = agent === 'opencode' ? openCodeHookService : openCode2HookService
    const source = resolveOpenCodeSourceConfigDir(env)
    const config = resolveOpenCodeConfigDirectory({
      ...process.env,
      ...env,
      XDG_CONFIG_HOME:
        readSessionShellStartupEnvVar('XDG_CONFIG_HOME', env) ??
        env.XDG_CONFIG_HOME ??
        process.env.XDG_CONFIG_HOME
    })
    return service.installManagedPlugin(source, config)
  }
  const dir =
    resolvePiAgentSourceDir(env, agent) ??
    getDefaultPiAgentDir(agent, env.PI_CONFIG_DIR ?? process.env.PI_CONFIG_DIR)
  if (!existsSync(dir)) {
    return undefined
  }
  let failure: unknown
  const installed = piTitlebarExtensionService.installManagedExtensions(dir, agent, {
    report: (error) => {
      failure ??= error
    }
  })
  if (failure) {
    throw failure
  }
  return installed.statusExtensionPath
}
