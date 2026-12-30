import type { PluginManifest } from '#shared/plugins/manifest/plugin-manifest'
import {
  normalizePluginConsents,
  normalizePluginIdList
} from '#shared/plugins/approval/plugin-consent-state'
import { pluginHostVersion } from '#shared/plugins/installation/plugin-host-version'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { getActiveTeamCapabilities } from '../../orca-profiles/cloud-auth/active-team-capabilities'
import { PLUGIN_KILL_LIST } from '../catalog/plugin-kill-list-service'
import { readPluginPublishedList } from '../catalog/plugin-published-list'
import { readChatAppApprovalNotice } from '../chat-apps/chat-app-approval'
import { getCatalogManagingTeams } from '../catalog/plugin-marketplace-team-policy'
import { findTeamPluginBlock } from '../installation/plugin-team-install-policy'
import {
  discoverPlugins,
  getPluginsDataDir,
  getUserPluginsDir,
  isInvalidDiscoveredPlugin,
  type DiscoveredPlugin
} from './plugin-discovery'
import { readPluginLockfile } from '../installation/plugin-install-lockfile-store'
import { buildPluginList } from './plugin-list-projection'
import type { PluginListProjectionContext } from './plugin-list-projection-context'
import type { PluginHostListEntry } from '#shared/plugins/plugin-list-entry'
import type { PluginService } from '../plugin-service'

/** Installed plugins as clients see them. With the plugin system off the service discovers
 *  nothing, so this reads the install tree on demand; that never activates or starts anything,
 *  and startup with the system off stays free of plugin I/O. */
async function discoveredForClients(
  pluginService: PluginService
): Promise<readonly DiscoveredPlugin[]> {
  if (pluginService.options.isPluginSystemEnabled()) {
    return pluginService.getDiscovered()
  }
  return discoverPlugins({
    pluginsDir: getUserPluginsDir(pluginService.options.userDataPath),
    devPluginPaths: pluginService.options.getDevPluginPaths(),
    hostVersion: pluginService.options.hostVersion,
    persistLockfileRecovery: false
  })
}

/**
 * The plugin list paired clients see. Split out of `ipc/plugins.ts` so the runtime's
 * `plugins.list` RPC can reach it without dragging `ipcMain` into its module graph —
 * the same reason preflight and the SSH registry moved.
 */
export async function listPluginsForClients(
  pluginService: PluginService
): Promise<PluginHostListEntry[]> {
  await pluginService.whenReady()
  const lock = await readPluginLockfile(getUserPluginsDir(pluginService.options.userDataPath), {
    persistRecovery: pluginService.options.isPluginSystemEnabled()
  })
  return buildPluginList(pluginService, lock, await discoveredForClients(pluginService))
}

/** One installed plugin's parsed manifest, for pages that show what it declares before (or
 *  without) activation. Null when the plugin is unknown or its manifest is invalid. */
export async function readInstalledPluginManifest(
  pluginService: PluginService,
  pluginKey: string
): Promise<PluginManifest | null> {
  await pluginService.whenReady()
  const plugin = (await discoveredForClients(pluginService)).find(
    (candidate) => candidate.pluginKey === pluginKey
  )
  return plugin && !isInvalidDiscoveredPlugin(plugin) ? plugin.manifest : null
}

/** Read-only installed-plugin inventory while the plugin system is disabled and unloaded. */
export async function listInstalledPluginsWhileDisabled(input: {
  userDataPath: string
  appVersion: string
  settings: GlobalSettings
}): Promise<PluginHostListEntry[]> {
  const pluginsDir = getUserPluginsDir(input.userDataPath)
  const pluginsDataDir = getPluginsDataDir(input.userDataPath)
  const [lock, discovered, cachedKillList, chatAppNotice] = await Promise.all([
    readPluginLockfile(pluginsDir, { persistRecovery: false }),
    discoverPlugins({
      pluginsDir,
      devPluginPaths: normalizePluginIdList(input.settings.devPluginPaths),
      hostVersion: pluginHostVersion(input.appVersion),
      persistLockfileRecovery: false
    }),
    readPluginPublishedList(PLUGIN_KILL_LIST, pluginsDataDir).catch(() => null),
    readChatAppApprovalNotice(pluginsDataDir)
  ])
  if (discovered.length === 0) {
    return []
  }
  const killListByKey = new Map(
    cachedKillList?.plugins.map((entry) => [entry.pluginKey, entry] as const) ?? []
  )
  const disabledContext: PluginListProjectionContext = {
    getDiscovered: () => [],
    activationState: () => 'disabled',
    workerState: () => ({ state: 'inactive', restarts: 0 }),
    activationError: () => null,
    captureLog: () => () => {},
    chatAppNotice,
    options: {
      getPluginConsents: () => normalizePluginConsents(input.settings.pluginConsents),
      getDisabledPlugins: () => normalizePluginIdList(input.settings.disabledPlugins),
      getPluginKillListEntry: (pluginKey) =>
        killListByKey.get(pluginKey) ?? findTeamPluginBlock(pluginKey),
      getCatalogManagingTeams: (source) =>
        getCatalogManagingTeams(source, getActiveTeamCapabilities())
    },
    contentPacks: {
      commands: { preview: () => [] },
      vmRecipes: { preview: () => [] }
    }
  }
  return buildPluginList(disabledContext, lock, discovered)
}

/** Read-only manifest lookup while the plugin system is disabled and unloaded. */
export async function readInstalledPluginManifestWhileDisabled(input: {
  userDataPath: string
  appVersion: string
  settings: GlobalSettings
  pluginKey: string
}): Promise<PluginManifest | null> {
  const discovered = await discoverPlugins({
    pluginsDir: getUserPluginsDir(input.userDataPath),
    devPluginPaths: normalizePluginIdList(input.settings.devPluginPaths),
    hostVersion: pluginHostVersion(input.appVersion),
    persistLockfileRecovery: false
  })
  const plugin = discovered.find((candidate) => candidate.pluginKey === input.pluginKey)
  return plugin && !isInvalidDiscoveredPlugin(plugin) ? plugin.manifest : null
}
