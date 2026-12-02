import type { Store } from '../persistence/loading-store/store'
import {
  normalizePluginConsents,
  normalizePluginIdList
} from '../../shared/plugins/approval/plugin-consent-state'
import { ORCA_CLOUD_TEAM_POLICY_FLAGS } from '../../shared/orca-profiles/orca-cloud-team-policy'
import { getActiveTeamCapabilities } from '../orca-profiles/cloud-auth/active-team-capabilities'
import { getCatalogManagingTeams } from './catalog/plugin-marketplace-team-policy'
import { getRequiredTeamPlugins } from './installation/plugin-team-install-policy'
import type { PluginServiceOptions } from './plugin-service-options'

export type PluginServiceStoreOptions = Pick<
  PluginServiceOptions,
  | 'isPluginSystemEnabled'
  | 'getDisabledPlugins'
  | 'getRequiredPlugins'
  | 'getCatalogManagingTeams'
  | 'getPluginConsents'
  | 'getDevPluginPaths'
>

/** The PluginService options read from settings and team policy, shared by desktop and orcad. */
export function pluginServiceStoreOptions(store: Store): PluginServiceStoreOptions {
  return {
    // With the setting off, discovery returns nothing and no plugin code path runs at all.
    isPluginSystemEnabled: () =>
      store.getSettings().pluginSystemEnabled === true &&
      getActiveTeamCapabilities()?.flags[ORCA_CLOUD_TEAM_POLICY_FLAGS.plugins] !== false,
    getDisabledPlugins: () => normalizePluginIdList(store.getSettings().disabledPlugins),
    getRequiredPlugins: getRequiredTeamPlugins,
    getCatalogManagingTeams: (source) =>
      getCatalogManagingTeams(source, getActiveTeamCapabilities()),
    getPluginConsents: () => normalizePluginConsents(store.getSettings().pluginConsents),
    getDevPluginPaths: () => normalizePluginIdList(store.getSettings().devPluginPaths)
  }
}
