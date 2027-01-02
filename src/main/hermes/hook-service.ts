import { dirname, resolve } from 'node:path'
import type { SFTPWrapper } from 'ssh2'
import { removeTreeKeepingLinkTargetsSync } from '#shared/file-write/windows-transient-lock-removal'

import type {
  AgentHookInstallState,
  AgentHookInstallStatus
} from '#shared/agent-hook-listener/configuration/agent-hook-types'

import {
  type HermesConfig,
  getConfigEnablement,
  installOrcaStatusContent,
  refreshProfileOrcaStatusContent,
  removeOrcaStatusContent
} from './hermes-config-yaml'
import { getHermesHome, resolveHermesActiveProfileHome } from './hermes-default-home'
import { hermesSettingsHome, hermesSettingsProfileHome } from './hermes-arguments-profile'
import { ensureHermesGatewayPluginCurrent } from './hermes-gateway-plugin-currency'
import {
  getConfigPath,
  getPluginDir,
  getPluginFilesState,
  listManagedProfileHomes,
  readConfigFile,
  writeConfigFile,
  writePluginFiles
} from './hermes-home-filesystem'
import { installHermesHooksRemote } from './hermes-remote-hook-install'
import type { ManagedAgentHookInstallOptions } from '../agent-hooks/installation/managed-agent-hook-registry'
import type { AgentLaunchProfileSettings } from '#shared/agent-launch/choices/tui-agent-launch-defaults'
import { hermesProfileRoot } from '#shared/agent-launch/startup/hermes-profile'
import { listLiveHermesProfileHomes } from '#shared/hermes/hermes-active-profile-home'

function buildStatus(configPath: string, config: HermesConfig): AgentHookInstallStatus {
  const pluginFiles = getPluginFilesState()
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
  plugin: { beforeConfig?: (pluginDir: string) => void; afterConfig?: (pluginDir: string) => void },
  wanted: ReadonlySet<string> = new Set()
): void {
  for (const home of listManagedProfileHomes(homes.roots, wanted)) {
    // The process's own home takes the full install, not a profile refresh.
    if (resolve(home) === resolve(homes.processHome)) {
      continue
    }
    try {
      const configPath = getConfigPath(home)
      const parsed = readConfigFile(configPath)
      const next = parsed.ok ? update(parsed.content, wanted.has(home)) : { content: null }
      if (!parsed.ok || next.content === null) {
        continue
      }
      const pluginDir = getPluginDir(home)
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
    const configPath = getConfigPath()
    const parsed = readConfigFile(configPath)
    if (!parsed.ok) {
      return {
        agent: 'hermes',
        state: 'error',
        configPath,
        managedHooksPresent: getPluginFilesState().managed,
        failureKind: parsed.failureKind,
        detail: `Could not parse Hermes config.yaml: ${parsed.detail}`
      }
    }
    return buildStatus(configPath, parsed.config)
  }

  async install(options?: ManagedAgentHookInstallOptions): Promise<AgentHookInstallStatus> {
    const settings = options?.launchSettings ?? {}
    const homes = hermesHomesForSettings(settings, getHermesHome())
    // A launch runs its sticky or Arguments profile; other live profiles also need the plugin.
    const [activeHomes, settingsProfileHome, liveProfileHomes] = await Promise.all([
      Promise.all(
        [...new Set([homes.processHome, homes.launchHome])].map(resolveHermesActiveProfileHome)
      ),
      hermesSettingsProfileHome(hermesProfileRoot(homes.launchHome), settings),
      listLiveHermesProfileHomes(homes.roots)
    ])
    const launchedHomes = [...activeHomes, settingsProfileHome].flatMap((home) =>
      home ? [home] : []
    )
    const reloadTargets = new Set(launchedHomes.map((home) => resolve(home)))
    const wanted = new Set([...launchedHomes, ...liveProfileHomes])
    // A disable that removed the hooks during the await must not be undone by this write.
    if (options?.shouldContinue?.() === false) {
      return this.getStatus()
    }
    const configPath = getConfigPath(homes.processHome)
    const pluginFiles = getPluginFilesState()
    const parsed = readConfigFile(configPath)
    if (!parsed.ok) {
      return {
        agent: 'hermes',
        state: 'error',
        configPath,
        managedHooksPresent: pluginFiles.managed,
        failureKind: parsed.failureKind,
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
      return buildStatus(configPath, parsed.config)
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
    writePluginFiles()
    if (next.content !== parsed.content) {
      writeConfigFile(configPath, next.content)
    }
    reloadStaleGateway(dirname(configPath))
    // Every live profile gets the plugin; only active/launched profiles reload a running gateway.
    updateManagedProfiles(
      homes,
      refreshProfileOrcaStatusContent,
      {
        beforeConfig: writePluginFiles,
        afterConfig: (pluginDir) => {
          const home = dirname(dirname(pluginDir))
          if (reloadTargets.has(resolve(home))) {
            reloadStaleGateway(home)
          }
        }
      },
      wanted
    )
    return this.getStatus()
  }

  installRemote(sftp: SFTPWrapper, remoteHome: string): Promise<AgentHookInstallStatus> {
    return installHermesHooksRemote(sftp, remoteHome)
  }

  remove(options?: Pick<ManagedAgentHookInstallOptions, 'launchSettings'>): AgentHookInstallStatus {
    const configPath = getConfigPath()
    const parsed = readConfigFile(configPath)
    if (!parsed.ok) {
      return {
        agent: 'hermes',
        state: 'error',
        configPath,
        managedHooksPresent: getPluginFilesState().managed,
        failureKind: parsed.failureKind,
        detail: `Could not parse Hermes config.yaml: ${parsed.detail}`
      }
    }
    const next = removeOrcaStatusContent(parsed.content)
    if (next.content === null) {
      return {
        agent: 'hermes',
        state: 'error',
        configPath,
        managedHooksPresent: getPluginFilesState().managed,
        detail: `Could not update Hermes config.yaml: ${next.detail ?? 'unknown error'}`
      }
    }
    if (next.content !== parsed.content) {
      writeConfigFile(configPath, next.content)
    }
    const pluginDir = getPluginDir()
    if (getPluginFilesState(pluginDir).managed) {
      removeTreeKeepingLinkTargetsSync(pluginDir)
    }
    updateManagedProfiles(
      hermesHomesForSettings(options?.launchSettings ?? {}, getHermesHome()),
      removeOrcaStatusContent,
      {
        afterConfig: (dir) => removeTreeKeepingLinkTargetsSync(dir)
      }
    )
    return this.getStatus()
  }
}

export const hermesHookService = new HermesHookService()
