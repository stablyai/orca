import { readdir, readFile, stat } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import type { AgentHookInstallStatus } from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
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
import { errorStatus } from './managed-agent-hook-status-report'
import type { ManagedHookSettings } from './managed-agent-hook-controls'
import { OPENCODE_MARKER, OPENCODE_PLUGIN_FILES } from './opencode-pi-plugin-hook-files'
import {
  getOpenCodePluginSource,
  getOpenCode2PluginSource
} from '../../opencode/status-hooks/plugin-source/status-plugin-module-source'
import {
  openCodeTuiPluginDirName,
  resolveOpenCodeTuiSource
} from '../../../shared/agent-launch/plugins/opencode/opencode-tui-plugin-install'
import type { BARE_SHELL_PLUGIN_AGENTS } from './local-agent-cli-presence'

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

function openCodeFiles(agent: keyof typeof services) {
  const file = OPENCODE_PLUGIN_FILES[agent === 'opencode' ? 0 : 1]
  const source = agent === 'opencode' ? getOpenCodePluginSource() : getOpenCode2PluginSource()
  const dir = openCodeTuiPluginDirName(file)
  return [
    [file, source],
    [join(dir, 'tui.js'), resolveOpenCodeTuiSource(source, dir).tuiSource]
  ] as const
}

async function checkPlugins(dir: string, files: ReturnType<typeof openCodeFiles>) {
  let current = true
  for (const [name, source] of files) {
    const path = join(dir, 'plugins', name)
    const installed = await readFile(path, 'utf8').catch(missing)
    if (installed !== undefined && !installed.includes(OPENCODE_MARKER)) {
      throw Object.assign(new Error('Plugin already exists'), { path, code: 'EEXIST' })
    }
    current &&= installed === source
  }
  return current
}

function missing(error: unknown) {
  if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
    return undefined
  }
  throw error
}

export async function installPluginAgents(
  agents: readonly PluginAgent[],
  settings: ManagedHookSettings,
  allowed?: (agent: PluginAgent) => boolean,
  fallbackOnly = false
): Promise<AgentHookInstallStatus[]> {
  if (!agents.some((agent) => allowed?.(agent) !== false)) {
    return []
  }
  const { HOME, SHELL, XDG_CONFIG_HOME } = process.env
  const shell = await readShellStartupEnvVarsAsync(
    ['XDG_CONFIG_HOME', 'PI_CONFIG_DIR', 'PI_CODING_AGENT_DIR'],
    HOME,
    SHELL,
    XDG_CONFIG_HOME
  )
  const results: AgentHookInstallStatus[] = []
  for (const agent of agents) {
    const active = () => allowed?.(agent) !== false
    if (!active()) {
      continue
    }
    let failure: AgentHookInstallStatus | undefined
    const report = (error: unknown) => {
      failure ??= { ...errorStatus(agent, error), failureKind: 'write' }
    }
    const env = resolveTuiAgentLaunchEnv(agent, settings)
    try {
      if (agent === 'pi' || agent === 'omp') {
        const source =
          agent === 'pi'
            ? (resolvePiAgentEnvDir(env, agent) ?? shell.PI_CODING_AGENT_DIR?.at(-1))
            : resolveScopedPiAgentSourceDir(env, agent)
        const config = env.PI_CONFIG_DIR ?? shell.PI_CONFIG_DIR?.at(-1) ?? process.env.PI_CONFIG_DIR
        const dir = source || getDefaultPiAgentDir(agent, config)
        const home = agent === 'omp' && fallbackOnly ? undefined : await stat(dir).catch(missing)
        if (!active()) {
          continue
        }
        if (home?.isDirectory()) {
          pi.installManagedExtensions(dir, agent, { report })
        } else if (agent === 'omp') {
          pi.buildOmpFallbackStatusEnv(report)
        } else {
          continue
        }
      } else {
        const service = services[agent]
        const files = openCodeFiles(agent)
        const home = shell.XDG_CONFIG_HOME?.at(-1) ?? env.XDG_CONFIG_HOME ?? XDG_CONFIG_HOME
        const config = resolveOpenCodeConfigDirectory({ XDG_CONFIG_HOME: home })
        for (const dir of [config, ...(await copies(agent))]) {
          if (!active()) {
            break
          }
          try {
            const current = await checkPlugins(dir, files)
            if (!active()) {
              break
            }
            if (dir === config) {
              service.writePluginToConfigDir(dir)
              continue
            }
            if (current) {
              continue
            }
            const manifest = await readFile(
              join(dir, OPENCODE_OVERLAY_MANIFEST_FILE),
              'utf8'
            ).catch(missing)
            if (!manifest) {
              continue
            }
            const source: unknown = JSON.parse(manifest)?.sourceConfigDir
            // An offline source must not make a plugin-free copy eligible for cleanup.
            if (
              typeof source === 'string' &&
              isAbsolute(source) &&
              (await stat(source).catch(missing))?.isDirectory() &&
              active()
            ) {
              service.installIntoSourceOverlay(dir, source, service, report)
            }
          } catch (error) {
            report(error)
          }
        }
      }
    } catch (error) {
      report(error)
    }
    if (active()) {
      results.push(
        failure ?? {
          agent,
          state: 'installed',
          managedHooksPresent: true,
          configPath: '',
          detail: null
        }
      )
    }
  }
  return results
}
