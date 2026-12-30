import { homedir } from 'node:os'
import type { ManagedHookSettings } from './managed-agent-hook-controls'
import * as commandLine from '#shared/agent-launch/startup/tui-agent-startup-shell'
import { PRIMARY_AGENT_DIR_ENV_BY_KIND as primary } from '#shared/agent-launch/catalog/pi-agent-kind'
import { readShellStartupEnvVarsAsync } from '../../pty/shell-startup/shell-startup-env-async'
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
  const grammar = commandLine.resolveStartupShell(process.platform)
  for (const agent of agents) {
    const command = settings?.agentCmdOverrides?.[agent]?.trim()
    const parsed = command && commandLine.tokenizeStartupCommand(command, grammar)
    if (parsed && (!parsed.ok || parsed.tokens.length !== 1)) {
      continue
    }
    const env = resolveTuiAgentLaunchEnv(agent, settings)
    const { HOME, SHELL, XDG_CONFIG_HOME } = { ...process.env, ...env }
    const openCode = agent === 'opencode' || agent === 'opencode2'
    const keys = openCode ? ['XDG_CONFIG_HOME', 'OPENCODE_CONFIG_DIR'] : [primary[agent]]
    const shell = await readShellStartupEnvVarsAsync(keys, HOME, SHELL, XDG_CONFIG_HOME)
    const startup = (key: string) => shell[key]?.at(-1)
    if (openCode) {
      const xdg = startup('XDG_CONFIG_HOME') ?? XDG_CONFIG_HOME
      if (launch.openCodeSourceDir(env, process.env, startup) || (xdg && !valid(xdg))) {
        continue
      }
      const path = resolveOpenCodeConfigDirectory({ ...process.env, ...env, XDG_CONFIG_HOME: xdg })
      const service = agent === 'opencode' ? openCodeHookService : openCode2HookService
      files[agent] = await service.managedHome(path)
      continue
    }
    const source = launch.piSourceDir(env, agent, startup)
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
