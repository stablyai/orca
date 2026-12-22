import {
  OPENCODE_CONFIG_DIR_ENV_KEYS,
  isOpenCodeLegacySharedConfigDir
} from '../../../opencode/status-hooks/legacy-shared-config-dir'
import {
  openCode2HookService,
  openCodeHookService
} from '../../../opencode/status-hooks/hook-service'
import { resolveOpenCodeSourceConfigDir } from './pi-agent'
import { restoreOrStripOverlayEnv } from '../../../../shared/agent-launch/startup/agent-overlay-env'
import { selectOpenCodeHookAgent } from '../../../../shared/agent-launch/startup/opencode-launch-command'
import { isTuiAgentEnabled } from '../../../../shared/agent-launch/catalog/tui-agent-selection'
import { resolveOpenCodeConfigDirectory } from '../../../../shared/agent-launch/plugins/opencode/opencode-config-directory'
import { readSessionShellStartupEnvVar } from '../../../pty/shell-startup/shell-startup-env'
import { lastHookOutcome } from '../../../agent-hooks/installation/managed-agent-hook-status-report'
import type { PtyHookSelection } from '../../../agent-hooks/installation/agent-hook-host-settings'
import type { BuildPtyHostEnvOptions } from './types'

type OpenCodeSourceConfig = {
  inheritedEnv: NodeJS.ProcessEnv
  directory: string | undefined
}

export function captureOpenCodeSourceConfig(
  env: Record<string, string>,
  userDataPath: string,
  isAgentHookAllowed?: PtyHookSelection['allowLocalHook']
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
  // A daemon or sibling shell can retain a retired path that main no longer sees.
  if (isAgentHookAllowed?.('opencode') ?? true) {
    openCodeHookService.refreshLegacySharedPlugin()
  }
  if (isAgentHookAllowed?.('opencode2') ?? true) {
    openCode2HookService.refreshLegacySharedPlugin()
  }
  const directory = resolveOpenCodeSourceConfigDir(env, inheritedEnv)
  return { inheritedEnv, directory: isLegacyDirectory(directory) ? undefined : directory }
}

export function applyOpenCodeStatusPluginEnv(
  id: string,
  env: Record<string, string>,
  config: OpenCodeSourceConfig,
  options: Pick<
    BuildPtyHostEnvOptions & PtyHookSelection,
    | 'awaitingHookDecision'
    | 'allowLocalHook'
    | 'launchAgent'
    | 'agentStatusHooksEnabled'
    | 'disabledTuiAgents'
    | 'isWsl'
    | 'shellPath'
    | 'agentsOnPath'
  >,
  command: string | undefined
): 'opencode' | 'opencode2' | null {
  const select = (defer: boolean) =>
    selectOpenCodeHookAgent(
      options.launchAgent,
      command,
      (candidate) =>
        (options.agentStatusHooksEnabled || options.awaitingHookDecision === true) &&
        isTuiAgentEnabled(candidate, options.disabledTuiAgents) &&
        (defer || options.isWsl === true || (options.allowLocalHook?.(candidate) ?? true)),
      (candidate) => options.agentsOnPath?.has(candidate) === true
    )
  const selected = select(false)
  const agent = selected ?? (options.awaitingHookDecision ? select(true) : null)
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
  if (!agent) {
    return null
  }
  const service = agent === 'opencode2' ? openCode2HookService : openCodeHookService
  // Both plugins share the default folder. A pending shell cannot predict which one will be enabled.
  if (
    selected ||
    config.directory ||
    options.launchAgent ||
    command ||
    !options.agentsOnPath?.has('opencode2') ||
    !options.agentsOnPath.has('opencode')
  ) {
    env.ORCA_OPENCODE_AGENT = agent
  }
  // WSL owns its config writes; only the guest overlay may enter a WSL pane.
  if (!options.isWsl) {
    const executionEnv = { ...process.env, ...env }
    const shellConfigHome = readSessionShellStartupEnvVar('XDG_CONFIG_HOME', env, options.shellPath)
    const defaultConfigDir = resolveOpenCodeConfigDirectory({
      ...executionEnv,
      XDG_CONFIG_HOME: shellConfigHome ?? executionEnv.XDG_CONFIG_HOME
    })
    Object.assign(
      env,
      service.buildPtyEnv(
        id,
        config.directory,
        defaultConfigDir,
        (options.awaitingHookDecision && !options.allowLocalHook?.(agent)) ||
          (!!options.allowLocalHook && lastHookOutcome(agent)?.errorCode === 'EEXIST')
      )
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
