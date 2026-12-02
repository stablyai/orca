import { rmSync } from 'node:fs'
import { dirname } from 'node:path'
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
import { getHermesHome } from './hermes-default-home'
import { ensureHermesGatewayPluginCurrent } from './hermes-gateway-plugin-currency'
import {
  getActiveProfileHome,
  getConfigPath,
  getPluginDir,
  getPluginFilesState,
  listHermesProfileHomes,
  listManagedProfileHomes,
  listOwnedHermesPluginFiles,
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

// Why: each named profile loads plugins and client_env_passthrough from its own home, so a copy there must track Orca's.
// A failed write must not leave orca-status enabled without its plugin: install writes the plugin
// before the config, remove takes it out after.
function updateManagedProfiles(
  update: (content: string | null, active: boolean) => { content: string | null },
  plugin: { beforeConfig?: (pluginDir: string) => void; afterConfig?: (pluginDir: string) => void },
  active: string | null = null
): void {
  for (const home of listManagedProfileHomes(active)) {
    try {
      const configPath = getConfigPath(home)
      const parsed = readConfigFile(configPath)
      const next = parsed.ok ? update(parsed.content, home === active) : { content: null }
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
        detail: `Could not parse Hermes config.yaml: ${parsed.detail}`
      }
    }
    return buildStatus(configPath, parsed.config)
  }

  install(): AgentHookInstallStatus {
    const configPath = getConfigPath()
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
    // A root's chats and bots run its active profile, which loads only its own plugins.
    updateManagedProfiles(
      refreshProfileOrcaStatusContent,
      {
        beforeConfig: writePluginFiles,
        afterConfig: (pluginDir) => reloadStaleGateway(dirname(dirname(pluginDir)))
      },
      getActiveProfileHome()
    )
    return this.getStatus()
  }

  installRemote(sftp: SFTPWrapper, remoteHome: string): Promise<AgentHookInstallStatus> {
    return installHermesHooksRemote(sftp, remoteHome)
  }

  remove(): AgentHookInstallStatus {
    const configPath = getConfigPath()
    const pluginDir = getPluginDir()
    const parsed = readConfigFile(configPath)
    if (!parsed.ok) {
      return {
        agent: 'hermes',
        state: 'error',
        configPath,
        managedHooksPresent: getPluginFilesState().managed,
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
    if (getPluginFilesState(pluginDir).managed) {
      rmSync(pluginDir, { recursive: true, force: true })
    }
    updateManagedProfiles(removeOrcaStatusContent, {
      afterConfig: (dir) => rmSync(dir, { recursive: true, force: true })
    })
    return this.getStatus()
  }

  removeGuestHooks(canModify: (path: string) => boolean): AgentHookInstallStatus {
    const failures: string[] = []
    for (const home of [getHermesHome(), ...listHermesProfileHomes()]) {
      const configPath = getConfigPath(home)
      const pluginDir = getPluginDir(home)
      try {
        const owned = listOwnedHermesPluginFiles(pluginDir)
        if (!owned.length) {
          continue
        }
        if (!canModify(configPath) || !canModify(pluginDir)) {
          throw new Error('Hermes hooks are redirected outside the guest home.')
        }
        const parsed = readConfigFile(configPath)
        const next = parsed.ok ? removeOrcaStatusContent(parsed.content).content : null
        if (next === null) {
          throw new Error('Could not update Hermes config.yaml.')
        }
        if (parsed.ok && next !== parsed.content) {
          writeConfigFile(configPath, next)
        }
        for (const filePath of owned) {
          rmSync(filePath, { force: true })
        }
      } catch {
        failures.push(configPath)
      }
    }
    return failures.length
      ? {
          agent: 'hermes',
          state: 'error',
          configPath: failures[0],
          managedHooksPresent: true,
          detail: 'Could not remove hooks from every Hermes profile.'
        }
      : this.getStatus()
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
