import { lstat, readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import {
  isAgentHookInstallAllowed,
  type AgentHookConsentGlobalSettings,
  type PluginAgentHookConsentTarget
} from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import type { AgentHookConsentInstallRow } from '../../../shared/agent-hook-listener/configuration/agent-hook-consent-contract'
import type { AgentHookInstallSkipReason } from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import {
  PRIMARY_AGENT_DIR_ENV_BY_KIND,
  SOURCE_AGENT_DIR_ENV_BY_KIND,
  type PiAgentKind
} from '../../../shared/agent-launch/catalog/pi-agent-kind'
import { normalizeDisabledTuiAgents } from '../../../shared/agent-launch/catalog/tui-agent-selection'
import {
  resolveTuiAgentLaunchEnv,
  type AgentLaunchProfileSettings
} from '../../../shared/agent-launch/choices/tui-agent-launch-defaults'
import { resolveOpenCodeConfigDirectory } from '../../../shared/agent-launch/plugins/opencode/opencode-config-directory'
import { openCodeTuiPluginDirName } from '../../../shared/agent-launch/plugins/opencode/opencode-tui-plugin-install'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import {
  ORCA_OPENCODE2_PLUGIN_FILE,
  openCode2HookService,
  openCodeHookService
} from '../../opencode/status-hooks/hook-service'
import { ORCA_OPENCODE_PLUGIN_FILE } from '../../opencode/status-hooks/overlay-dir-names'
import { ORCA_PI_AGENT_STATUS_EXTENSION_FILE } from '../../pi/managed-extensions/agent-status/agent-status-extension-source'
import { ORCA_PI_PREFILL_EXTENSION_FILE } from '../../pi/managed-extensions/prefill-extension-source'
import {
  ORCA_MANAGED_EXTENSION_MARKER,
  getDefaultPiAgentDir,
  piTitlebarExtensionService
} from '../../pi/managed-extensions/titlebar-extension-service'
import { ORCA_PI_EXTENSION_FILE } from '../../pi/managed-extensions/titlebar-extension-source'
import { readShellStartupEnvVarsAsync } from '../../pty/shell-startup/shell-startup-env-async'
import { shortenHomePath } from './agent-hook-consent-offer'
import {
  detectLocalTuiAgentCliPresence,
  type LocalCliPresenceByAgent
} from './local-agent-cli-presence'
import { OPENCODE_MARKER } from './opencode-pi-plugin-hook-files'

const SHELL_ENV_NAMES = [
  'OPENCODE_CONFIG_DIR',
  'XDG_CONFIG_HOME',
  'PI_CODING_AGENT_DIR',
  'PRIME_AGENT_CODING_AGENT_DIR',
  'PI_CONFIG_DIR'
] as const

type ShellStartupEnv = Partial<Record<(typeof SHELL_ENV_NAMES)[number], string[]>>

export type PluginConsentSettings =
  | (Partial<
      Pick<GlobalSettings, 'agentCmdOverrides' | 'agentStatusHooksEnabled' | 'disabledTuiAgents'>
    > &
      AgentHookConsentGlobalSettings &
      AgentLaunchProfileSettings)
  | null

export type InstallPluginAgentHooksOptions = {
  agents: readonly PluginAgentHookConsentTarget[]
  knownPresentAgents?: readonly PluginAgentHookConsentTarget[]
  shouldContinue: (agent: PluginAgentHookConsentTarget) => boolean
  shouldHydrateShellPath?: boolean
  consentActive?: boolean
  onInstallError?: (agent: PluginAgentHookConsentTarget, error: unknown) => void
  detectPresence?: typeof detectLocalTuiAgentCliPresence
}

const isPi = (agent: PluginAgentHookConsentTarget): agent is PiAgentKind =>
  agent !== 'opencode' && agent !== 'opencode2'

const rowOf = (
  agent: PluginAgentHookConsentTarget,
  state: AgentHookConsentInstallRow['state'],
  managedHooksPresent: boolean,
  configPath = '',
  extra: Partial<Pick<AgentHookConsentInstallRow, 'skipReason' | 'failureKind'>> = {}
): AgentHookConsentInstallRow => ({ agent, state, managedHooksPresent, configPath, ...extra })

const isEnoent = (err: unknown): boolean =>
  typeof err === 'object' && err !== null && 'code' in err && err.code === 'ENOENT'

const readEnv = (launch: Record<string, string>, key: string): string | undefined =>
  (launch[key] ?? process.env[key])?.trim() || undefined

async function assertOwnedOrAbsent(
  files: readonly string[],
  marker: string,
  dirs: readonly string[]
): Promise<void> {
  for (const target of [...dirs, ...files]) {
    const isDir = dirs.includes(target)
    let stat: Awaited<ReturnType<typeof lstat>>
    try {
      stat = await lstat(target)
    } catch (err) {
      if (isEnoent(err)) {
        continue
      }
      throw err
    }
    if (stat.isSymbolicLink() || (isDir ? !stat.isDirectory() : !stat.isFile())) {
      throw new Error(`Refusing to overwrite symlink or unexpected plugin entry: ${target}`)
    }
    if (!isDir && !(await readFile(target, 'utf8')).includes(marker)) {
      throw new Error(`Refusing to overwrite user-owned plugin file: ${target}`)
    }
  }
}

function hasCustomOverlay(
  agent: PluginAgentHookConsentTarget,
  launch: Record<string, string>,
  shell: ShellStartupEnv
): boolean {
  if (!isPi(agent)) {
    const dir = readEnv(launch, 'OPENCODE_CONFIG_DIR')
    const own = readEnv(launch, 'ORCA_OPENCODE_CONFIG_DIR')
    return Boolean(
      readEnv(launch, 'ORCA_OPENCODE_SOURCE_CONFIG_DIR') ||
      (dir && dir !== own) ||
      (!dir && shell.OPENCODE_CONFIG_DIR?.length)
    )
  }
  if (readEnv(launch, SOURCE_AGENT_DIR_ENV_BY_KIND[agent])) {
    return true
  }
  const primary = readEnv(launch, PRIMARY_AGENT_DIR_ENV_BY_KIND[agent])
  if (agent === 'prime-agent') {
    return Boolean(primary || shell.PRIME_AGENT_CODING_AGENT_DIR?.length)
  }
  const piOwn = readEnv(launch, 'ORCA_PI_CODING_AGENT_DIR')
  const ompOwn = readEnv(launch, 'ORCA_OMP_CODING_AGENT_DIR')
  const cfg =
    agent === 'omp' ? (readEnv(launch, 'PI_CONFIG_DIR') ?? shell.PI_CONFIG_DIR?.at(-1)) : undefined
  return Boolean(
    (primary && primary !== piOwn && primary !== ompOwn) ||
    shell.PI_CODING_AGENT_DIR?.length ||
    (cfg && cfg !== '.omp')
  )
}

async function writePluginTarget(
  agent: PluginAgentHookConsentTarget,
  settings: PluginConsentSettings,
  opts: InstallPluginAgentHooksOptions,
  shell: ShellStartupEnv
): Promise<AgentHookConsentInstallRow> {
  let display = ''
  try {
    const launch = settings ? resolveTuiAgentLaunchEnv(agent, settings) : {}
    if (isPi(agent)) {
      const dir = getDefaultPiAgentDir(agent, undefined)
      const extDir = join(dir, 'extensions')
      const statusPath = join(extDir, ORCA_PI_AGENT_STATUS_EXTENSION_FILE)
      display = shortenHomePath(statusPath)
      if (hasCustomOverlay(agent, launch, shell)) {
        return rowOf(agent, 'skipped', false, display, { skipReason: 'hooks_disabled' })
      }
      const files =
        agent === 'prime-agent'
          ? [statusPath]
          : [
              join(extDir, ORCA_PI_EXTENSION_FILE),
              join(extDir, ORCA_PI_PREFILL_EXTENSION_FILE),
              statusPath
            ]
      await assertOwnedOrAbsent(files, ORCA_MANAGED_EXTENSION_MARKER, [extDir])
      const outcome = piTitlebarExtensionService.installCanonicalExtensions(dir, agent, () =>
        opts.shouldContinue(agent)
      )
      if (outcome === 'aborted') {
        return rowOf(agent, 'skipped', false, display, { skipReason: 'hooks_disabled' })
      }
      if (outcome !== 'installed') {
        throw new Error(`Could not write canonical ${agent} extensions`)
      }
      return rowOf(agent, 'installed', true, display)
    }

    const xdg = shell.XDG_CONFIG_HOME?.at(-1) ?? readEnv(launch, 'XDG_CONFIG_HOME')
    const configDir = resolveOpenCodeConfigDirectory(
      xdg ? { ...process.env, XDG_CONFIG_HOME: xdg } : process.env
    )
    const file = agent === 'opencode2' ? ORCA_OPENCODE2_PLUGIN_FILE : ORCA_OPENCODE_PLUGIN_FILE
    const pluginsDir = join(configDir, 'plugins')
    const pluginPath = join(pluginsDir, file)
    const tuiDir = join(pluginsDir, openCodeTuiPluginDirName(file))
    display = shortenHomePath(pluginPath)
    if (hasCustomOverlay(agent, launch, shell)) {
      return rowOf(agent, 'skipped', false, display, { skipReason: 'hooks_disabled' })
    }
    await assertOwnedOrAbsent([join(tuiDir, 'tui.js'), pluginPath], OPENCODE_MARKER, [
      pluginsDir,
      tuiDir
    ])
    const service = agent === 'opencode2' ? openCode2HookService : openCodeHookService
    const written = service.installCanonicalPlugin(configDir, () => opts.shouldContinue(agent))
    return written
      ? rowOf(agent, 'installed', true, shortenHomePath(written))
      : rowOf(agent, 'skipped', false, display, { skipReason: 'hooks_disabled' })
  } catch (error) {
    try {
      opts.onInstallError?.(agent, error)
    } catch (telemetryError) {
      console.error(
        '[agent-hooks] Failed to record plugin install-failure telemetry:',
        telemetryError
      )
    }
    return rowOf(agent, 'error', false, display, { failureKind: 'write' })
  }
}

export async function installPluginAgentHooks(
  settings: PluginConsentSettings,
  opts: InstallPluginAgentHooksOptions
): Promise<AgentHookConsentInstallRow[]> {
  if (opts.agents.length === 0) {
    return []
  }
  const disabled = new Set(normalizeDisabledTuiAgents(settings?.disabledTuiAgents))
  const allowed = (agent: PluginAgentHookConsentTarget) =>
    isAgentHookInstallAllowed(settings, agent, opts.consentActive)
  const known = opts.knownPresentAgents?.length ? new Set(opts.knownPresentAgents) : null
  const enabled = opts.agents.filter((agent) => !disabled.has(agent) && allowed(agent))
  let presence: LocalCliPresenceByAgent<PluginAgentHookConsentTarget> = {}
  let probeFailed = false
  if (enabled.length > 0) {
    try {
      presence = await (opts.detectPresence ?? detectLocalTuiAgentCliPresence)(enabled, settings, {
        shouldHydrateShellPath: opts.shouldHydrateShellPath
      })
    } catch {
      probeFailed = true
    }
  }
  const shell =
    enabled.length > 0
      ? await readShellStartupEnvVarsAsync(
          SHELL_ENV_NAMES,
          process.env.HOME || homedir(),
          process.env.SHELL,
          process.env.XDG_CONFIG_HOME
        )
      : {}
  const rows: AgentHookConsentInstallRow[] = []
  for (const agent of opts.agents) {
    const reason: AgentHookInstallSkipReason | null = disabled.has(agent)
      ? 'agent_disabled'
      : !allowed(agent)
        ? 'not_consented'
        : !opts.shouldContinue(agent)
          ? 'hooks_disabled'
          : presence[agent]?.state !== 'found' && !known?.has(agent)
            ? presence[agent]?.state === 'unknown' || probeFailed
              ? 'cli_presence_unknown'
              : 'cli_not_found'
            : null
    rows.push(
      reason
        ? rowOf(agent, 'skipped', false, '', { skipReason: reason })
        : await writePluginTarget(agent, settings, opts, shell)
    )
  }
  return rows
}
