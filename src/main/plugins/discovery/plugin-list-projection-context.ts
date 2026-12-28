import type { PluginService } from '../plugin-service'

export type PluginListProjectionContext = Pick<
  PluginService,
  'getDiscovered' | 'activationState' | 'workerState' | 'activationError' | 'captureLog'
> & {
  hookSkips?: Pick<PluginService['hookSkips'], 'count'>
  options: Pick<
    PluginService['options'],
    | 'getPluginConsents'
    | 'getDisabledPlugins'
    | 'getPluginKillListEntry'
    | 'getCatalogManagingTeams'
  >
  contentPacks: {
    commands: Pick<PluginService['contentPacks']['commands'], 'preview'>
    vmRecipes: Pick<PluginService['contentPacks']['vmRecipes'], 'preview'>
  }
}
