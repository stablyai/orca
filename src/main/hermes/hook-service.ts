import { existsSync, rmdirSync, rmSync } from 'node:fs'
import { errorStatus } from '../agent-hooks/installation/managed-agent-hook-status-report'
import { dirname, join, resolve } from 'node:path'
import type { SFTPWrapper } from 'ssh2'

import type {
  AgentHookInstallState,
  AgentHookInstallStatus
} from '../../shared/agent-hook-listener/configuration/agent-hook-types'

import {
  type HermesConfig,
  disablePlugin,
  updateConfigContent,
  getConfigEnablement,
  installOrcaStatusContent,
  refreshProfileOrcaStatusContent,
  removeOrcaStatusContent
} from './hermes-config-yaml'
import { HERMES_CHAT_PLUGIN_NAME } from './hermes-managed-plugin-source'
import { getHermesHome, resolveHermesActiveProfileHome } from './hermes-default-home'
import { hermesSettingsHome, hermesSettingsProfileHome } from './hermes-arguments-profile'
import { ensureHermesGatewayPluginCurrent } from './hermes-gateway-plugin-currency'
import {
  getConfigPath,
  getPluginDir,
  getPluginFilesState,
  listHermesProfileHomes,
  readConfigFile,
  writeConfigFile,
  writePluginFiles
} from './hermes-home-filesystem'
import { installHermesHooksRemote } from './hermes-remote-hook-install'
import type { ManagedAgentHookInstallOptions } from '../agent-hooks/installation/managed-agent-hook-registry'
import type { AgentLaunchProfileSettings } from '../../shared/agent-launch/choices/tui-agent-launch-defaults'
import { hermesProfileRoot } from '../../shared/agent-launch/startup/hermes-profile'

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

async function launchHomes(homes: HermesHomes, settings: AgentLaunchProfileSettings) {
  const launched = await Promise.all([
    ...[...new Set([homes.processHome, homes.launchHome])].map(resolveHermesActiveProfileHome),
    hermesSettingsProfileHome(hermesProfileRoot(homes.launchHome), settings)
  ])
  return new Set(launched.flatMap((home) => (home ? [home] : [])))
}

// A profile change can redirect a launch without touching the root config or Orca settings.
export async function hermesLaunchHookFiles(
  settings: AgentLaunchProfileSettings
): Promise<string[]> {
  const homes = hermesHomesForSettings(settings, getHermesHome())
  const selected = await launchHomes(homes, settings)
  selected.add(homes.processHome)
  return [...selected].flatMap((home) => {
    const dir = getPluginDir(home)
    return [getConfigPath(home), join(dir, 'plugin.yaml'), join(dir, '__init__.py')]
  })
}

function removePluginFiles(dir: string): void {
  const files = getPluginFilesState(dir)
  if (files.error || files.unmanaged) {
    return
  }
  for (const file of files.contents.keys()) {
    rmSync(file, { force: true })
  }
  try {
    rmdirSync(dir)
  } catch {
    // Leave any user files and Python caches in place.
  }
}

// A terminal plugin also provides Chat identity. Switch providers in one config edit.
function commitPluginChange(configPath: string, before: string | null, next: string): void {
  const dir = getPluginDir(dirname(configPath), HERMES_CHAT_PLUGIN_NAME)
  const session = getPluginFilesState(dir)
  const ownedChat = session.managed || (!session.present && session.contents.size > 0)
  if (ownedChat || (!session.present && next.includes(HERMES_CHAT_PLUGIN_NAME))) {
    const edit = updateConfigContent(next, (config) =>
      disablePlugin(config, HERMES_CHAT_PLUGIN_NAME)
    )
    if (edit.content === null) {
      throw new Error(edit.detail ?? 'Could not replace the Hermes Chat plugin')
    }
    next = edit.content
  }
  writeConfigFile(configPath, before, next)
  if (ownedChat) {
    removePluginFiles(dir)
  }
}

function installLaunchedProfiles(homes: HermesHomes, launched: ReadonlySet<string>): void {
  for (const home of launched) {
    // Never create a missing HERMES_HOME just because the launch env pins it.
    if (resolve(home) === resolve(homes.processHome) || !existsSync(home)) {
      continue
    }
    try {
      const configPath = getConfigPath(home)
      const parsed = readConfigFile(configPath)
      if (!parsed.ok) {
        continue
      }
      const next = refreshProfileOrcaStatusContent(parsed.content, true)
      if (next.content === null) {
        continue
      }
      writePluginFiles(getPluginDir(home))
      commitPluginChange(configPath, parsed.content, next.content)
      reloadStaleGateway(home)
    } catch (error) {
      console.warn(`[hermes] skipped profile ${home}:`, error)
    }
  }
}

function removeProfilePlugins(home: string): void {
  const status = getPluginFilesState(getPluginDir(home))
  const chat = getPluginFilesState(getPluginDir(home, HERMES_CHAT_PLUGIN_NAME))
  const configPath = getConfigPath(home)
  const parsed = readConfigFile(configPath)
  if (!parsed.ok) {
    if (!status.managed && !chat.managed) {
      return
    }
    throw new Error(`Could not parse Hermes config.yaml: ${parsed.detail}`)
  }
  // A missing plugin can still have a stale registration. Never disable a user-owned copy.
  const removeStatus =
    status.managed ||
    (!status.present && (status.contents.size > 0 || getConfigEnablement(parsed.config).enabled))
  const removeChat =
    chat.managed ||
    (!chat.present &&
      (chat.contents.size > 0 ||
        getConfigEnablement(parsed.config, HERMES_CHAT_PLUGIN_NAME).enabled))
  if (!removeStatus && !removeChat) {
    return
  }
  // Chat alone never adds terminal passthrough names.
  const next: ReturnType<typeof removeOrcaStatusContent> = removeStatus
    ? removeOrcaStatusContent(parsed.content)
    : { content: parsed.content ?? '' }
  if (next.content === null) {
    throw new Error(`Could not update Hermes config.yaml: ${next.detail ?? 'unknown error'}`)
  }
  commitPluginChange(configPath, parsed.content, next.content)
  if (removeStatus && status.contents.size > 0) {
    removePluginFiles(getPluginDir(home))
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
    const launchedHomes = await launchHomes(homes, settings)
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
    commitPluginChange(configPath, parsed.content, next.content)
    reloadStaleGateway(dirname(configPath))
    installLaunchedProfiles(homes, launchedHomes)
    return this.getStatus()
  }

  installRemote(sftp: SFTPWrapper, remoteHome: string): Promise<AgentHookInstallStatus> {
    return installHermesHooksRemote(sftp, remoteHome)
  }

  remove(options?: Pick<ManagedAgentHookInstallOptions, 'launchSettings'>): AgentHookInstallStatus {
    const homes = hermesHomesForSettings(options?.launchSettings ?? {}, getHermesHome())
    let failure: AgentHookInstallStatus | undefined
    for (const home of listHermesProfileHomes(homes.roots)) {
      try {
        removeProfilePlugins(home)
      } catch (error) {
        failure ??= {
          ...errorStatus('hermes', error),
          configPath: getConfigPath(home),
          managedHooksPresent: true
        }
      }
    }
    return failure ?? this.getStatus()
  }
}

export const hermesHookService = new HermesHookService()
