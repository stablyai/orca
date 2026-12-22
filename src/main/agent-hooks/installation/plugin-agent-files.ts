import { readdir, readFile, stat } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import type { AgentHookWriteTarget } from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import { isAgentStatusHooksEnabledForAgent } from '../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import { resolveTuiAgentLaunchEnv } from '../../../shared/agent-launch/choices/tui-agent-launch-defaults'
import { resolveOpenCodeConfigDirectory } from '../../../shared/agent-launch/plugins/opencode/opencode-config-directory'
import {
  resolveScopedPiAgentSourceDir,
  resolvePiAgentEnvDir
} from '../../ipc/pty/host-env/pi-agent'
import { openCodeHookService, openCode2HookService } from '../../opencode/status-hooks/hook-service'
import { OPENCODE_OVERLAY_MANIFEST_FILE } from '../../opencode/status-hooks/opencode-overlay-manifest'
import { inspectSourceDirectory } from '../../opencode/status-hooks/overlay-source-ownership'
import {
  getDefaultPiAgentDir,
  piTitlebarExtensionService as pi
} from '../../pi/managed-extensions/titlebar-extension-service'
import { readShellStartupEnvVarsAsync } from '../../pty/shell-startup/shell-startup-env-async'
import type { ManagedHookSettings } from './managed-agent-hook-controls'
import { removePluginHookFiles } from './opencode-pi-plugin-hook-files'
import type { BARE_SHELL_PLUGIN_AGENTS } from './bare-shell-plugin-agent-presence'

type PluginAgent = (typeof BARE_SHELL_PLUGIN_AGENTS)[number]
const services = { opencode: openCodeHookService, opencode2: openCode2HookService }

async function copies(agent: keyof typeof services) {
  const root = services[agent].getOverlayRoot()
  if ((await inspectSourceDirectory(root)) !== 'present') {
    return []
  }
  const entries = await readdir(root, { withFileTypes: true }).catch(() => [])
  return entries
    .filter((entry) => entry.isDirectory() && /^[a-f0-9]{32}$/.test(entry.name))
    .map((entry) => join(root, entry.name))
}

export async function installPluginAgents(
  agents: readonly PluginAgent[],
  settings: ManagedHookSettings,
  allowed?: (agent: PluginAgent) => boolean
) {
  const { HOME, SHELL, XDG_CONFIG_HOME } = process.env
  const shell = await readShellStartupEnvVarsAsync(
    ['XDG_CONFIG_HOME', 'PI_CONFIG_DIR', 'PI_CODING_AGENT_DIR'],
    HOME,
    SHELL,
    XDG_CONFIG_HOME
  )
  for (const agent of agents) {
    const env = resolveTuiAgentLaunchEnv(agent, settings)
    if (agent === 'pi' || agent === 'omp') {
      const source =
        agent === 'pi'
          ? (resolvePiAgentEnvDir(env, agent) ?? shell.PI_CODING_AGENT_DIR?.at(-1))
          : resolveScopedPiAgentSourceDir(env, agent)
      const config = env.PI_CONFIG_DIR ?? shell.PI_CONFIG_DIR?.at(-1) ?? process.env.PI_CONFIG_DIR
      const dir = source || getDefaultPiAgentDir(agent, config)
      const exists = await stat(dir).then(
        (s) => s.isDirectory(),
        () => false
      )
      if (allowed?.(agent) === false) {
        continue
      }
      if (exists) {
        pi.installManagedExtensions(dir, agent)
      } else if (agent === 'omp') {
        pi.buildOmpFallbackStatusEnv()
      }
      continue
    }
    const service = services[agent]
    for (const directory of await copies(agent)) {
      try {
        const manifest = await readFile(join(directory, OPENCODE_OVERLAY_MANIFEST_FILE), 'utf8')
        const source: unknown = JSON.parse(manifest)?.sourceConfigDir
        // Installing in an offline copy would make its saved preferences eligible for cleanup.
        if (
          typeof source === 'string' &&
          isAbsolute(source) &&
          (await stat(source)).isDirectory() &&
          allowed?.(agent) !== false
        ) {
          service.installIntoSourceOverlay(directory, source, service)
        }
      } catch {
        continue
      }
    }
    if (allowed?.(agent) === false) {
      continue
    }
    const home = shell.XDG_CONFIG_HOME?.at(-1) ?? env.XDG_CONFIG_HOME ?? XDG_CONFIG_HOME
    try {
      service.writePluginToConfigDir(resolveOpenCodeConfigDirectory({ XDG_CONFIG_HOME: home }))
    } catch {
      // An unwritable config must not stop the other installers.
    }
  }
}

export async function removePluginAgents(
  launchSettings: NonNullable<ManagedHookSettings>,
  targets?: readonly AgentHookWriteTarget[]
) {
  const admission = launchSettings.agentHookAdmission
  if (admission?.version !== 3 || admission.phase === 'waiting' || admission.autoOff) {
    return []
  }
  const versions = ['opencode', 'opencode2'] as const
  const remove = (agent: PluginAgent) => !targets || targets.includes(agent)
  const openCode = versions.some(remove)
  const agents = (['pi', 'omp'] as const).filter(remove)
  await removePluginHookFiles({
    launchSettings,
    agents: openCode ? [...agents, 'opencode'] : agents,
    ompFallbackDir: pi.ompFallbackDir()
  })
  if (!openCode) {
    return []
  }
  for (const agent of versions) {
    for (const openCodeConfigDir of await copies(agent)) {
      if ((await inspectSourceDirectory(join(openCodeConfigDir, 'plugins'))) === 'present') {
        await removePluginHookFiles({ openCodeConfigDir, agents: ['opencode'] })
      }
    }
  }
  return versions.filter(
    (agent) => !remove(agent) && isAgentStatusHooksEnabledForAgent(launchSettings, agent)
  )
}
