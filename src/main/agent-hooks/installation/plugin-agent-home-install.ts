import { homedir } from 'node:os'
import {
  PRIMARY_AGENT_DIR_ENV_BY_KIND as primary,
  SOURCE_AGENT_DIR_ENV_BY_KIND as source
} from '#shared/agent-launch/catalog/pi-agent-kind'
import { resolveTuiAgentLaunchEnv } from '#shared/agent-launch/choices/tui-agent-launch-defaults'
import { resolveOpenCodeConfigDirectory } from '#shared/agent-launch/plugins/opencode/opencode-config-directory'
import { readEnvironmentVariable } from '#shared/shell/launch/environment-overlay'
import { openCodeHookService, openCode2HookService } from '../../opencode/status-hooks/hook-service'
import * as pi from '../../pi/managed-extensions/titlebar-extension-service'
import { readShellStartupFileContents } from '../../pty/shell-startup/shell-startup-env-async'
import type { ManagedHookSettings } from './managed-agent-hook-controls'
import type { PluginFiles } from './managed-agent-hook-status-report'
import type { PluginHookAgent } from './plugin-hook-directories'

const openCode = [
  'OPENCODE_CONFIG_DIR',
  'ORCA_OPENCODE_CONFIG_DIR',
  'ORCA_OPENCODE_SOURCE_CONFIG_DIR',
  'XDG_CONFIG_HOME'
]
const folderVariables = {
  pi: [primary.pi, source.pi, 'ORCA_PI_CODING_AGENT_DIR'],
  omp: [primary.omp, source.omp, 'ORCA_OMP_CODING_AGENT_DIR', 'PI_CONFIG_DIR'],
  'prime-agent': [primary['prime-agent'], source['prime-agent']],
  opencode: openCode,
  opencode2: openCode
}

export async function pluginHomes(agents: PluginHookAgent[], settings: ManagedHookSettings) {
  const files: PluginFiles = {}
  const home = homedir()
  const homeKey = process.platform === 'win32' ? 'USERPROFILE' : 'HOME'
  const startup = new Map<string, string>()
  for (const agent of agents) {
    const env = resolveTuiAgentLaunchEnv(agent, settings)
    const folders = folderVariables[agent]
    if (
      readEnvironmentVariable(env, homeKey) !== undefined ||
      (process.env[homeKey] ?? home) !== home ||
      folders.some(
        (key) => readEnvironmentVariable(env, key) !== undefined || process.env[key] !== undefined
      )
    ) {
      continue
    }
    if (process.platform !== 'win32') {
      const shell = env.SHELL ?? process.env.SHELL ?? 'zsh'
      const config = env.XDG_CONFIG_HOME ?? process.env.XDG_CONFIG_HOME
      const key = `${shell}\0${config ?? ''}`
      let text = startup.get(key)
      if (text === undefined) {
        const loaded = await readShellStartupFileContents(home, shell, config)
        text = loaded?.contents.join('\n') ?? ''
        startup.set(key, text)
      }
      if (new RegExp(`\\b(HOME|${folders.join('|')})\\b`).test(text)) {
        continue
      }
    }
    if (agent === 'opencode' || agent === 'opencode2') {
      const path = resolveOpenCodeConfigDirectory()
      const service = agent === 'opencode' ? openCodeHookService : openCode2HookService
      files[agent] = { path, write: service.homeWriter(path) }
    } else {
      const path = pi.getDefaultPiAgentDir(agent, undefined)
      files[agent] = { path, write: pi.piTitlebarExtensionService.homeWriter(path, agent) }
    }
  }
  return files
}
