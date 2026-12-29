import { getAgentLaunchExecutableName } from '#shared/agent-launch/startup/agent-command-line-intent'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { writeOverlayOpenCodePluginAtomically } from '#shared/agent-launch/plugins/opencode/opencode-plugin-atomic-write'
import { isOverlayOpenCodePluginCurrent } from '#shared/agent-launch/plugins/opencode/opencode-installed-plugin'
import { readOpenCodeInlineConfig } from '../../opencode/opencode-inline-config'
import { getStatusPluginManagedXdgSource } from '../../opencode/status-hooks/plugin-source/status-plugin-managed-xdg-source'
import * as hooks from '../../agent-hooks/installation/managed-agent-hook-status-report'
import { piTitlebarExtensionService as pi } from '../../pi/managed-extensions/titlebar-extension-service'
import { resolveLoginShellEnvironment } from '../../shell-environment/login-shell-environment'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { readShellStartupEnvVarsAsync } from '../shell-startup/shell-startup-env-async'
import { bareShellPluginPresence } from '../../agent-hooks/installation/bare-shell-plugin-agent-presence'
import {
  OPENCODE_CONFIG_DIR_ENV_KEYS,
  isOpenCodeLegacySharedConfigDir
} from '../../opencode/status-hooks/legacy-shared-config-dir'
import { openCode2HookService, openCodeHookService } from '../../opencode/status-hooks/hook-service'
import { launchConfigHome, resolveOpenCodeSourceConfigDir } from './pi-agent'
import { restoreOrStripOverlayEnv } from '#shared/agent-launch/startup/agent-overlay-env'
import { selectOpenCodeHookAgent } from '#shared/agent-launch/startup/opencode-launch-command'
import { isTuiAgentEnabled } from '#shared/agent-launch/catalog/tui-agent-selection'
import { resolveOpenCodeConfigDirectory } from '#shared/agent-launch/plugins/opencode/opencode-config-directory'
import type { PtyHookSelection } from '../../agent-hooks/installation/agent-hook-host-settings'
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
    openCodeHookService.refreshLegacySharedPlugin(!!isAgentHookAllowed)
  }
  if (isAgentHookAllowed?.('opencode2') ?? true) {
    openCode2HookService.refreshLegacySharedPlugin(!!isAgentHookAllowed)
  }
  const directory = resolveOpenCodeSourceConfigDir(env, inheritedEnv)
  return { inheritedEnv, directory: isLegacyDirectory(directory) ? undefined : directory }
}

function addAccountShellPlugin(env: Record<string, string>, agent: string) {
  const config = readOpenCodeInlineConfig(
    env.OPENCODE_CONFIG_CONTENT ?? process.env.OPENCODE_CONFIG_CONTENT
  )
  if (!config || (config.plugin !== undefined && !Array.isArray(config.plugin))) {
    return
  }
  const dir = join(getAppEnvironment().getPath('userData'), 'orca-opencode-shell')
  const file = join(dir, 'server.js')
  const source = [
    ...getStatusPluginManagedXdgSource(),
    'const server = async () => ({ "shell.env": async (_, output) => applyManagedDataAccountHostXdgShellEnvOverlay(output.env) });',
    'async function setup(ctx) { const registration = await registerManagedDataAccountShellXdgHook(ctx.shell); return () => registration?.dispose?.(); }',
    'export default process.env.ORCA_OPENCODE_PLUGIN_API === "v1" ? server : { id: "orca-opencode-shell", server, setup };'
  ].join('\n')
  if (!isOverlayOpenCodePluginCurrent(file, source)) {
    writeOverlayOpenCodePluginAtomically(file, source)
  }
  const api = env.ORCA_OPENCODE_PLUGIN_API ?? (agent === 'opencode2' ? 'v2' : 'v1')
  const url = pathToFileURL(api === 'v2' ? dir : file).href
  env.OPENCODE_CONFIG_CONTENT = JSON.stringify({
    ...config,
    plugin: [...new Set([...(config.plugin ?? []), url])]
  })
}

export function applyOpenCodeStatusPluginEnv(
  id: string,
  env: Record<string, string>,
  config: OpenCodeSourceConfig,
  options: Pick<
    BuildPtyHostEnvOptions & PtyHookSelection,
    | 'pendingPlugins'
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
  if (
    !selected &&
    !options.isWsl &&
    env.ORCA_DATA_ACCOUNT_PROVIDER === 'opencode' &&
    env.ORCA_DATA_ACCOUNT_DATA_HOME &&
    env.XDG_DATA_HOME === env.ORCA_DATA_ACCOUNT_DATA_HOME
  ) {
    addAccountShellPlugin(env, options.launchAgent ?? getAgentLaunchExecutableName(command))
    return null
  }
  if (!agent && (!options.pendingPlugins || config.directory)) {
    return null
  }
  if (agent) {
    env.ORCA_OPENCODE_AGENT = agent
  }
  // WSL owns its config writes; only the guest overlay may enter a WSL pane.
  if (!options.isWsl) {
    const executionEnv = { ...process.env, ...env }
    const defaultConfigDir = resolveOpenCodeConfigDirectory({
      ...executionEnv,
      XDG_CONFIG_HOME: launchConfigHome(env, options.shellPath)
    })
    if (!agent) {
      openCodeHookService.remember(id, undefined, defaultConfigDir)
      openCode2HookService.remember(id, undefined, defaultConfigDir)
      return null
    }
    const service = agent === 'opencode2' ? openCode2HookService : openCodeHookService
    const mode = !selected ? 'waiting' : options.allowLocalHook ? 'managed' : 'legacy'
    Object.assign(env, service.buildPtyEnv(id, config.directory, defaultConfigDir, mode))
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

// A live daemon pane is adopted without rebuilding its environment.
export async function restorePluginFolders(
  id: string,
  settings: GlobalSettings,
  launchAgent: BuildPtyHostEnvOptions['launchAgent'],
  catchUp: (files: hooks.PluginFiles) => Promise<void>
) {
  if (hooks.waitingPlugins.has(id)) {
    return
  }
  const enabled = (a: 'opencode' | 'opencode2' | 'pi' | 'omp') =>
    isTuiAgentEnabled(a, settings.disabledTuiAgents)
  const omp = enabled('omp') && (!launchAgent || launchAgent === 'omp')
  const search = bareShellPluginPresence(settings).agents
  const files: hooks.PluginFiles = { probing: search }
  hooks.waitingPlugins.set(id, files)
  // A kept shell may still name the fallback even if this search finds an OMP home.
  if (omp) {
    pi.rememberOmpFallback(id)
    void catchUp(files).catch(() => {})
  }
  const env = process.env
  const { HOME, SHELL, XDG_CONFIG_HOME } = env
  const keys = ['XDG_CONFIG_HOME', 'OPENCODE_CONFIG_DIR', 'PI_CODING_AGENT_DIR'] as const
  const [agents, shell, login] = await Promise.all([
    search,
    readShellStartupEnvVarsAsync(keys, HOME, SHELL, XDG_CONFIG_HOME),
    resolveLoginShellEnvironment({ shellOverride: SHELL, cachedOnly: true })
  ])
  if (hooks.waitingPlugins.get(id) !== files) {
    return
  }
  delete files.probing
  const agent = selectOpenCodeHookAgent(launchAgent, undefined, enabled, (a) => agents.has(a))
  if (agent) {
    const service = agent === 'opencode2' ? openCode2HookService : openCodeHookService
    const source = env.OPENCODE_CONFIG_DIR ?? shell.OPENCODE_CONFIG_DIR?.at(-1)
    const home = resolveOpenCodeConfigDirectory({
      XDG_CONFIG_HOME: shell.XDG_CONFIG_HOME?.at(-1) ?? XDG_CONFIG_HOME
    })
    service.remember(id, source, home)
  }
  const piDir =
    env.ORCA_PI_SOURCE_AGENT_DIR ?? env.PI_CODING_AGENT_DIR ?? shell.PI_CODING_AGENT_DIR?.at(-1)
  if (enabled('pi')) {
    pi.buildPtyEnv(id, piDir, 'pi', { waiting: true, cliOnPath: agents.has('pi') })
  }
  if (omp && agents.has('omp')) {
    const fallback = files.omp
    pi.buildPtyEnv(id, env.ORCA_OMP_SOURCE_AGENT_DIR, 'omp', {
      waiting: true,
      cliOnPath: true,
      configDirName: env.PI_CONFIG_DIR ?? login.PI_CONFIG_DIR
    })
    if (fallback && files.omp && files.omp.path !== fallback.path) {
      files.omp.fallback = fallback
    }
  }
  if (!Object.keys(files).length) {
    hooks.waitingPlugins.delete(id)
  }
  return catchUp(files)
}
