import { readdir, readFile, realpath, stat } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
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
import type { BARE_SHELL_PLUGIN_AGENTS } from './local-agent-cli-presence'

type PluginAgent = (typeof BARE_SHELL_PLUGIN_AGENTS)[number]
const services = { opencode: openCodeHookService, opencode2: openCode2HookService }
type OpenCodeCopy = { agent: keyof typeof services; dir: string; source: string; real: string }

async function realDirectory(dir: string) {
  return (await realpath(dir).catch(missing)) ?? resolve(dir)
}

async function openCodeCopies() {
  const copiesByAgent: OpenCodeCopy[] = []
  for (const agent of ['opencode', 'opencode2'] as const) {
    const root = services[agent].getOverlayRoot()
    if ((await inspectSourceDirectory(root)) !== 'present') {
      continue
    }
    for (const entry of await readdir(root, { withFileTypes: true })) {
      if (!entry.isDirectory() || !/^[a-f0-9]{32}$/.test(entry.name)) {
        continue
      }
      const dir = join(root, entry.name)
      const path = join(dir, OPENCODE_OVERLAY_MANIFEST_FILE)
      const source: unknown = await readFile(path, 'utf8')
        .then((text) => JSON.parse(text)?.sourceConfigDir)
        .catch(() => undefined)
      if (typeof source === 'string' && isAbsolute(source)) {
        copiesByAgent.push({ agent, dir, source, real: await realDirectory(source) })
      }
    }
  }
  return copiesByAgent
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
  const { HOME, SHELL, XDG_CONFIG_HOME, OPENCODE_CONFIG_DIR } = process.env
  const shell = await readShellStartupEnvVarsAsync(
    ['XDG_CONFIG_HOME', 'OPENCODE_CONFIG_DIR', 'PI_CONFIG_DIR', 'PI_CODING_AGENT_DIR'],
    HOME,
    SHELL,
    XDG_CONFIG_HOME
  )
  const results: AgentHookInstallStatus[] = []
  let overlays: OpenCodeCopy[] | undefined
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
        overlays ??= await openCodeCopies()
        const home = shell.XDG_CONFIG_HOME?.at(-1) ?? env.XDG_CONFIG_HOME ?? XDG_CONFIG_HOME
        const config = resolveOpenCodeConfigDirectory({ XDG_CONFIG_HOME: home })
        const real = await realDirectory(config)
        const custom =
          env.OPENCODE_CONFIG_DIR ?? OPENCODE_CONFIG_DIR ?? shell.OPENCODE_CONFIG_DIR?.at(-1)
        const isCustomSource =
          overlays.some((copy) => copy.real === real) ||
          (custom && (await realDirectory(custom)) === real)
        if (!isCustomSource && active()) {
          try {
            service.writePluginToDirectory(config, 'canonical', true)
          } catch (error) {
            report(error)
          }
        }
        for (const copy of overlays) {
          if (copy.agent !== agent || !active()) {
            continue
          }
          if ((await stat(copy.source).catch(missing))?.isDirectory() && active()) {
            service.installIntoSourceOverlay(copy.dir, copy.source, service, report)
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
