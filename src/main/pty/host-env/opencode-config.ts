import {
  captureAgentHookLaunch,
  ensureOpenCodeHookRefresh,
  hasPendingOpenCodeHookRefresh
} from '../../agent-hooks/installation/agent-hook-launch-state'
import { OPENCODE_PLUGIN_FILES } from '../../agent-hooks/installation/opencode-pi-plugin-hook-files'
import {
  OPENCODE_CONFIG_DIR_ENV_KEYS,
  isOpenCodeLegacySharedConfigDir
} from '../../opencode/status-hooks/legacy-shared-config-dir'
import { openCode2HookService, openCodeHookService } from '../../opencode/status-hooks/hook-service'
import { readInstalledStatusPlugin } from '../../opencode/status-hooks/installed-status-plugin'
import { resolveOpenCodeSourceConfigDir } from './pi-agent'
import { restoreOrStripOverlayEnv } from '#shared/agent-launch/startup/agent-overlay-env'
import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { isTuiAgentEnabled } from '#shared/agent-launch/catalog/tui-agent-selection'
import { resolveOpenCodeConfigDirectory } from '#shared/agent-launch/plugins/opencode/opencode-config-directory'
import { readSessionShellStartupEnvVar } from '../shell-startup/shell-startup-env'
import type { PtyHookSelection } from '../../agent-hooks/installation/agent-hook-host-settings'
import type { BuildPtyHostEnvOptions } from './types'

type OpenCodeSourceConfig = {
  inheritedEnv: NodeJS.ProcessEnv
  directory: string | undefined
}

export function captureOpenCodeSourceConfig(
  env: Record<string, string>,
  userDataPath: string
): OpenCodeSourceConfig {
  const isLegacyDirectory = (dir: string | undefined): boolean =>
    isOpenCodeLegacySharedConfigDir(dir, userDataPath)
  const inheritedEnv: NodeJS.ProcessEnv = {}
  for (const key of OPENCODE_CONFIG_DIR_ENV_KEYS) {
    if (isLegacyDirectory(env[key])) {
      delete env[key]
    }
    if (!isLegacyDirectory(process.env[key])) {
      inheritedEnv[key] = process.env[key]
    }
  }
  const directory = resolveOpenCodeSourceConfigDir(env, inheritedEnv)
  return { inheritedEnv, directory: isLegacyDirectory(directory) ? undefined : directory }
}

function serviceFor(agent: 'opencode' | 'opencode2') {
  return agent === 'opencode2' ? openCode2HookService : openCodeHookService
}

export async function existingOpenCodeOverlay(
  env: Record<string, string>,
  reuse: NonNullable<PtyHookSelection['reuseHook']>
) {
  const agents = (['opencode', 'opencode2'] as const).filter(reuse)
  if (!agents.length) {
    return undefined
  }
  const { directory } = captureOpenCodeSourceConfig(
    { ...env },
    getAppEnvironment().getPath('userData')
  )
  if (!directory && agents.length === 2 && hasPendingOpenCodeHookRefresh()) {
    const config = resolveOpenCodeConfigDirectory({ ...process.env, ...env })
    if (config !== resolveOpenCodeConfigDirectory()) {
      return undefined
    }
    // Older plugins in the shared directory both report until their startup refresh runs.
    const installed = await Promise.all(
      OPENCODE_PLUGIN_FILES.map((file) =>
        readInstalledStatusPlugin(config, file, false).catch(() => undefined)
      )
    )
    if (installed.every(Boolean) && agents.every(reuse)) {
      await ensureOpenCodeHookRefresh()
    }
  } else if (directory) {
    for (const agent of agents) {
      const current = captureAgentHookLaunch(agent)
      const dir = await serviceFor(agent).existingSourceOverlay(
        directory,
        () => current() && reuse(agent)
      )
      if (dir) {
        return { agent, source: directory, dir }
      }
    }
  }
  return undefined
}

export function applyOpenCodeStatusPluginEnv(
  id: string,
  env: Record<string, string>,
  config: OpenCodeSourceConfig,
  options: Pick<
    BuildPtyHostEnvOptions & PtyHookSelection,
    | 'allowLocalHook'
    | 'reuseHook'
    | 'existingOpenCodeOverlay'
    | 'launchAgent'
    | 'agentStatusHooksEnabled'
    | 'disabledTuiAgents'
    | 'isWsl'
    | 'shellPath'
  >
): 'opencode' | 'opencode2' | null {
  const { launchAgent, existingOpenCodeOverlay: overlay } = options
  const existing =
    !options.isWsl &&
    overlay &&
    (!launchAgent || launchAgent === overlay.agent) &&
    overlay.source === config.directory &&
    options.reuseHook?.(overlay.agent)
      ? overlay
      : undefined
  const agent = existing?.agent ?? launchAgent
  restoreOrStripOverlayEnv(
    env,
    {
      primary: 'OPENCODE_CONFIG_DIR',
      overlay: 'ORCA_OPENCODE_CONFIG_DIR',
      source: 'ORCA_OPENCODE_SOURCE_CONFIG_DIR',
      preserveExplicitPrimary: true
    },
    config.inheritedEnv
  )
  delete env.ORCA_OPENCODE_AGENT
  if (!agent && !options.isWsl && options.reuseHook) {
    const enabled = (['opencode', 'opencode2'] as const).filter(options.reuseHook)
    if (enabled.length === 1) {
      env.ORCA_OPENCODE_AGENT = enabled[0]
    }
    return null
  }
  if (agent !== 'opencode' && agent !== 'opencode2') {
    return null
  }
  const install = options.allowLocalHook?.(agent)
  if (
    !options.agentStatusHooksEnabled ||
    !isTuiAgentEnabled(agent, options.disabledTuiAgents) ||
    (!install && !options.reuseHook?.(agent))
  ) {
    env.ORCA_OPENCODE_AGENT = 'off'
    return null
  }
  env.ORCA_OPENCODE_AGENT = agent
  // WSL owns its config writes; only the guest overlay may enter a WSL pane.
  if (existing) {
    serviceFor(agent).configDirGc.reference(existing.dir)
    env.OPENCODE_CONFIG_DIR = existing.dir
  } else if (install && !options.isWsl) {
    const executionEnv = { ...process.env, ...env }
    const shellConfigHome = readSessionShellStartupEnvVar('XDG_CONFIG_HOME', env, options.shellPath)
    const defaultConfigDir = resolveOpenCodeConfigDirectory({
      ...executionEnv,
      XDG_CONFIG_HOME: shellConfigHome ?? executionEnv.XDG_CONFIG_HOME
    })
    Object.assign(
      env,
      serviceFor(agent).buildPtyEnv(id, config.directory, defaultConfigDir, 'managed')
    )
  }
  if (env.OPENCODE_CONFIG_DIR) {
    // Shell startup can re-export the default; preserve this pane's overlay and original source.
    env.ORCA_OPENCODE_CONFIG_DIR = env.OPENCODE_CONFIG_DIR
    if (config.directory) {
      env.ORCA_OPENCODE_SOURCE_CONFIG_DIR = config.directory
    } else {
      delete env.ORCA_OPENCODE_SOURCE_CONFIG_DIR
    }
  }
  return agent
}
