import { rmSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import type { SFTPWrapper } from 'ssh2'

import type {
  AgentHookInstallState,
  AgentHookInstallStatus
} from '../../shared/agent-hook-listener/configuration/agent-hook-types'

import {
  type HermesConfig,
  disablePlugin,
  enablePlugin,
  getConfigEnablement,
  installOrcaStatusContent,
  parseHermesConfig,
  refreshProfileOrcaStatusContent,
  removeOrcaStatusContent,
  updateConfigContent
} from './hermes-config-yaml'
import { getHermesHome, resolveHermesActiveProfileHome } from './hermes-default-home'
import { hermesSettingsHome, hermesSettingsProfileHome } from './hermes-arguments-profile'
import { ensureHermesGatewayPluginCurrent } from './hermes-gateway-plugin-currency'
import {
  getConfigPath,
  getPluginDir,
  getPluginFilesState,
  listManagedProfileHomes,
  listManagedHermesRemovalPaths,
  readConfigFile,
  writeConfigFile,
  writePluginFiles
} from './hermes-home-filesystem'
import {
  HERMES_EVENTS,
  HERMES_PLUGIN_NAME,
  getPluginInitSource,
  getPluginManifest
} from './hermes-managed-plugin-source'
import { installHermesHooksRemote } from './hermes-remote-hook-install'
import type {
  ManagedAgentHookInstallOptions,
  ManagedAgentHookRemovalOptions
} from '../agent-hooks/installation/managed-agent-hook-registry'
import type { AgentLaunchProfileSettings } from '../../shared/agent-launch/choices/tui-agent-launch-defaults'
import { hermesProfileRoot } from '../../shared/agent-launch/startup/hermes-profile'

function buildStatus(
  configPath: string,
  config: HermesConfig,
  pluginFiles: ReturnType<typeof getPluginFilesState>
): AgentHookInstallStatus {
  const enablement = getConfigEnablement(config)
  const details = [
    pluginFiles.detail,
    enablement.detail,
    !enablement.enabled ? 'orca-status is not enabled in Hermes config.yaml' : null,
    enablement.disabled ? 'orca-status is disabled in Hermes config.yaml' : null
  ].filter((detail): detail is string => Boolean(detail))

  let state: AgentHookInstallState
  if (!pluginFiles.present && !enablement.enabled) {
    state = 'not_installed'
  } else if (
    pluginFiles.present &&
    pluginFiles.managed &&
    enablement.enabled &&
    !enablement.disabled
  ) {
    state = 'installed'
  } else {
    state = 'partial'
  }

  return {
    agent: 'hermes',
    state,
    configPath,
    managedHooksPresent: pluginFiles.present && pluginFiles.managed,
    detail: state === 'installed' || state === 'not_installed' ? null : details.join('; ')
  }
}

type HermesHomes = { processHome: string; launchHome: string; roots: string[] }

/** This process's Hermes home, and the roots whose homes Orca's copies serve: its own, and the one
 *  the settings' launch env pins (a HERMES_HOME inside `profiles/` belongs to its root). */
function hermesHomesForSettings(
  settings: AgentLaunchProfileSettings,
  processHome: string
): HermesHomes {
  const launchHome = hermesSettingsHome(settings, processHome)
  return {
    processHome,
    launchHome,
    roots: [...new Set([processHome, launchHome].map(hermesProfileRoot))]
  }
}

// Why: each named profile loads plugins and client_env_passthrough from its own home, so a copy there must track Orca's.
// A failed write must not leave orca-status enabled without its plugin: install writes the plugin
// before the config, remove takes it out after.
function updateManagedProfiles(
  homes: HermesHomes,
  update: (content: string | null, wanted: boolean) => { content: string | null },
  plugin: {
    beforeConfig?: (pluginDir: string) => void
    afterConfig?: (pluginDir: string) => void
  },
  wanted: ReadonlySet<string> = new Set()
): void {
  for (const home of listManagedProfileHomes(homes.roots, wanted)) {
    // The process's own home takes the full install, not a profile refresh.
    if (resolve(home) === resolve(homes.processHome)) {
      continue
    }
    const configPath = getConfigPath(home)
    const pluginDir = getPluginDir(home)
    try {
      const parsed = readConfigFile(configPath)
      const next = parsed.ok ? update(parsed.content, wanted.has(home)) : { content: null }
      if (!parsed.ok || next.content === null) {
        continue
      }
      plugin.beforeConfig?.(pluginDir)
      if (next.content !== parsed.content) {
        writeConfigFile(configPath, next.content)
      }
      plugin.afterConfig?.(pluginDir)
    } catch (error) {
      console.warn(`[hermes] skipped profile ${home}:`, error)
    }
  }
}

/** A gateway already running keeps the plugin it loaded, so the one just written reaches its tools only after a reload. */
function reloadStaleGateway(home: string): void {
  void ensureHermesGatewayPluginCurrent(home).then(
    (state) => {
      if (state === 'stale') {
        console.warn(`[hermes] the gateway for ${home} still runs an older Orca plugin`)
      }
    },
    (error: unknown) => console.warn(`[hermes] could not check the gateway for ${home}:`, error)
  )
}

export class HermesHookService {
  getStatus(): AgentHookInstallStatus {
    const configPath = getConfigPath(getHermesHome())
    const pluginFiles = getPluginFilesState(getPluginDir(dirname(configPath)))
    const parsed = readConfigFile(configPath)
    if (!parsed.ok) {
      return {
        agent: 'hermes',
        state: 'error',
        configPath,
        managedHooksPresent: pluginFiles.managed,
        detail: `Could not parse Hermes config.yaml: ${parsed.detail}`
      }
    }
    return buildStatus(configPath, parsed.config, pluginFiles)
  }

  async getRemovalStatus(settings: AgentLaunchProfileSettings): Promise<AgentHookInstallStatus> {
    const homes = hermesHomesForSettings(settings, getHermesHome())
    const [configPath, ...additionalConfigPaths] = await listManagedHermesRemovalPaths(homes.roots)
    return {
      agent: 'hermes',
      state: configPath ? 'installed' : 'not_installed',
      configPath: configPath ?? '',
      managedHooksPresent: Boolean(configPath),
      additionalConfigPaths,
      detail: null
    }
  }

  async install(options?: ManagedAgentHookInstallOptions): Promise<AgentHookInstallStatus> {
    const settings = options?.launchSettings ?? {}
    const homes = hermesHomesForSettings(settings, getHermesHome())
    // A launch runs its home's sticky profile, or the live one its Arguments select.
    const launchedHomes = await Promise.all([
      ...[...new Set([homes.processHome, homes.launchHome])].map(resolveHermesActiveProfileHome),
      hermesSettingsProfileHome(hermesProfileRoot(homes.launchHome), settings)
    ])
    // A disable that removed the hooks during the await must not be undone by this write.
    if (options?.shouldContinue?.() === false) {
      return this.getStatus()
    }
    const configPath = getConfigPath(homes.processHome)
    const pluginFiles = getPluginFilesState(getPluginDir(homes.processHome))
    const parsed = readConfigFile(configPath)
    if (!parsed.ok) {
      return {
        agent: 'hermes',
        state: 'error',
        configPath,
        managedHooksPresent: pluginFiles.managed,
        detail: `Could not parse Hermes config.yaml: ${parsed.detail}`
      }
    }

    if (pluginFiles.error) {
      return {
        agent: 'hermes',
        state: 'error',
        configPath,
        managedHooksPresent: false,
        detail: pluginFiles.detail
      }
    }
    if (pluginFiles.unmanaged) {
      return buildStatus(configPath, parsed.config, pluginFiles)
    }

    const next = installOrcaStatusContent(parsed.content)
    if (next.content === null) {
      return {
        agent: 'hermes',
        state: 'error',
        configPath,
        managedHooksPresent: pluginFiles.managed,
        detail: `Could not update Hermes config.yaml: ${next.detail ?? 'unknown error'}`
      }
    }
    writePluginFiles(getPluginDir(homes.processHome))
    if (next.content !== parsed.content) {
      writeConfigFile(configPath, next.content)
    }
    reloadStaleGateway(dirname(configPath))
    // A root's chats and bots run its active profile, which loads only its own plugins.
    updateManagedProfiles(
      homes,
      refreshProfileOrcaStatusContent,
      {
        beforeConfig: writePluginFiles,
        afterConfig: (pluginDir) => reloadStaleGateway(dirname(dirname(pluginDir)))
      },
      new Set(launchedHomes.flatMap((home) => (home ? [home] : [])))
    )
    return this.getStatus()
  }

  installRemote(sftp: SFTPWrapper, remoteHome: string): Promise<AgentHookInstallStatus> {
    return installHermesHooksRemote(sftp, remoteHome)
  }

  remove(options?: ManagedAgentHookRemovalOptions): AgentHookInstallStatus {
    const homes = hermesHomesForSettings(options?.launchSettings ?? {}, getHermesHome())
    const managed = listManagedProfileHomes(homes.roots, new Set(), true)
    const paths = managed.flatMap((home) => [getConfigPath(home), getPluginDir(home)])
    options?.assertApprovedPaths?.('hermes', paths)
    const errors: string[] = []
    for (const home of managed) {
      const configPath = getConfigPath(home)
      const pluginDir = getPluginDir(home)
      try {
        const parsed = readConfigFile(configPath)
        if (!parsed.ok) {
          throw new Error(parsed.detail)
        }
        const next = removeOrcaStatusContent(parsed.content)
        if (next.content === null) {
          throw new Error(next.detail ?? 'Could not update Hermes config.yaml')
        }
        if (!getPluginFilesState(pluginDir).managed) {
          throw new Error('The Hermes plugin changed during removal.')
        }
        if (next.content !== parsed.content) {
          writeConfigFile(configPath, next.content)
        }
        const checked = readConfigFile(configPath)
        if (!checked.ok || getConfigEnablement(checked.config).enabled) {
          throw new Error('Could not verify Hermes plugin disablement.')
        }
        rmSync(pluginDir, { recursive: true, force: true })
        const files = getPluginFilesState(pluginDir)
        if (files.error || files.present) {
          throw new Error(files.detail ?? 'The Hermes plugin is still present.')
        }
      } catch (error) {
        errors.push(`${configPath}: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
    return {
      agent: 'hermes',
      state: errors.length ? 'error' : 'not_installed',
      configPath: paths[0] ?? '',
      additionalConfigPaths: paths.slice(1),
      managedHooksPresent: errors.length > 0,
      detail: errors.length ? errors.join('\n') : null
    }
  }
}

export const hermesHookService = new HermesHookService()

export const _internals = {
  HERMES_PLUGIN_NAME,
  HERMES_EVENTS,
  getHermesHome,
  getPluginManifest,
  getPluginInitSource,
  parseHermesConfig,
  enablePlugin,
  disablePlugin,
  updateConfigContent
}
