import { homedir } from 'node:os'
import type { ManagedHookSettings } from './managed-agent-hook-controls'
import { extractExecutableToken } from '#shared/agent-launch/installation/managed-agent-command-token'
import { inheritOmpLaunchEnvironment } from '../../pty/host-env/omp-launch-environment'
import type { PluginFiles } from './managed-agent-hook-status-report'
import { resolveTuiAgentLaunchEnv } from '#shared/agent-launch/choices/tui-agent-launch-defaults'
import { resolveOpenCodeConfigDirectory } from '#shared/agent-launch/plugins/opencode/opencode-config-directory'
import { openCodeHookService, openCode2HookService } from '../../opencode/status-hooks/hook-service'
import * as pi from '../../pi/managed-extensions/titlebar-extension-service'
import * as launch from '../../pty/host-env/pi-agent'
import { usableAgentDir, usableOmpConfigDir, type PluginHookAgent } from './plugin-hook-directories'

export async function pluginHomes(agents: PluginHookAgent[], settings: ManagedHookSettings) {
  const valid = (dir: string) => usableAgentDir(dir, homedir(), process.platform)
  const files: PluginFiles = {}
  for (const agent of agents) {
    const command = settings?.agentCmdOverrides?.[agent]?.trim()
    if (command && extractExecutableToken(command) !== command) {
      continue
    }
    const env = resolveTuiAgentLaunchEnv(agent, settings)
    if (agent === 'opencode' || agent === 'opencode2') {
      const xdg = launch.launchConfigHome(env)
      if (launch.resolveOpenCodeSourceConfigDir(env) || (xdg && !valid(xdg))) {
        continue
      }
      const path = resolveOpenCodeConfigDirectory({ ...process.env, ...env, XDG_CONFIG_HOME: xdg })
      const service = agent === 'opencode' ? openCodeHookService : openCode2HookService
      files[agent] = { path, write: () => service.installManagedPlugin(path) }
      continue
    }
    const source = launch.resolvePiAgentSourceDir(env, agent)
    const login = agent === 'omp' && !source && env.PI_CONFIG_DIR === undefined
    if (login && (await inheritOmpLaunchEnvironment(env, { launchAgent: agent })) === false) {
      continue
    }
    const config = env.PI_CONFIG_DIR ?? process.env.PI_CONFIG_DIR
    const path = source
      ? valid(source)
      : agent === 'omp' && config
        ? usableOmpConfigDir(config, homedir(), process.platform)
        : pi.getDefaultPiAgentDir(agent, undefined)
    if (path) {
      files[agent] = { path, write: pi.piTitlebarExtensionService.homeWriter(path, agent) }
    }
  }
  return files
}
