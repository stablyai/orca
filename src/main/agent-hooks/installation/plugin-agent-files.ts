import { stat } from 'node:fs/promises'
import type { AgentHookInstallStatus } from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import { resolveTuiAgentLaunchEnv } from '../../../shared/agent-launch/choices/tui-agent-launch-defaults'
import {
  resolveScopedPiAgentSourceDir,
  resolvePiAgentEnvDir
} from '../../ipc/pty/host-env/pi-agent'
import {
  openCodeHookService,
  openCode2HookService,
  waitingOpenCodePtys
} from '../../opencode/status-hooks/hook-service'
import {
  getDefaultPiAgentDir,
  piTitlebarExtensionService as pi
} from '../../pi/managed-extensions/titlebar-extension-service'
import { readShellStartupEnvVarsAsync } from '../../pty/shell-startup/shell-startup-env-async'
import { resolveLoginShellEnvironment } from '../../startup/shell-environment/login-shell-environment'
import { errorStatus } from './managed-agent-hook-status-report'
import type { ManagedHookSettings } from './managed-agent-hook-controls'
import type { BARE_SHELL_PLUGIN_AGENTS } from './local-agent-cli-presence'

type PluginAgent = (typeof BARE_SHELL_PLUGIN_AGENTS)[number]
const services = { opencode: openCodeHookService, opencode2: openCode2HookService }

function installWaiting(service: typeof openCodeHookService, report: (error: unknown) => void) {
  const installed = new Map<string | undefined, boolean>()
  for (const [id, [owner, source, home]] of waitingOpenCodePtys) {
    if (owner !== service) {
      continue
    }
    const dir = source ? `overlay:${source}` : home
    if (!installed.has(dir)) {
      installed.set(dir, true)
      service.buildPtyEnv(id, source, home, 'managed', (error) => {
        installed.set(dir, false)
        report(error)
      })
    }
    if (installed.get(dir)) {
      service.clearPty(id)
    }
  }
}

export async function installPluginAgents(
  agents: readonly PluginAgent[],
  settings: ManagedHookSettings,
  allowed?: (agent: PluginAgent) => boolean,
  fallbackOnly = false
): Promise<AgentHookInstallStatus[]> {
  const { HOME, SHELL, XDG_CONFIG_HOME: xdg } = process.env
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
    try {
      if (agent === 'pi' || agent === 'omp') {
        const env = resolveTuiAgentLaunchEnv(agent, settings)
        let dir: string
        if (agent === 'pi') {
          const keys = ['PI_CODING_AGENT_DIR'] as const
          const shell = await readShellStartupEnvVarsAsync(keys, HOME, SHELL, xdg)
          const source = resolvePiAgentEnvDir(env, agent) ?? shell.PI_CODING_AGENT_DIR?.at(-1)
          dir = source || getDefaultPiAgentDir(agent, undefined)
        } else {
          // Match the login environment already captured for the waiting shell.
          const options = { shellOverride: SHELL, cachedOnly: true }
          const login = await resolveLoginShellEnvironment(options)
          const config = env.PI_CONFIG_DIR ?? login.PI_CONFIG_DIR
          dir = resolveScopedPiAgentSourceDir(env, agent) || getDefaultPiAgentDir(agent, config)
        }
        const home =
          agent === 'omp' && fallbackOnly
            ? undefined
            : await stat(dir).catch((error) => {
                if (error.code !== 'ENOENT') {
                  throw error
                }
              })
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
        installWaiting(services[agent], report)
      }
    } catch (error) {
      report(error)
    }
    const installed = { agent, managedHooksPresent: true, configPath: '', detail: null }
    if (active()) {
      results.push(failure ?? { ...installed, state: 'installed' })
    }
  }
  return results
}
