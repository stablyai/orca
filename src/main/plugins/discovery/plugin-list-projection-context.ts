import type { chatAppApprovalNotice } from '../chat-apps/chat-app-approval'
import type { PluginService } from '../plugin-service'

export type PluginListProjectionContext = Pick<
  PluginService,
  'getDiscovered' | 'activationState' | 'workerState' | 'activationError' | 'captureLog'
> & {
  options: Pick<
    PluginService['options'],
    | 'getPluginConsents'
    | 'getDisabledPlugins'
    | 'getPluginKillListEntry'
    | 'getCatalogManagingTeams'
  >
  /** Instead of the list that is loaded, for while plugins are off. */
  chatAppNotice?: typeof chatAppApprovalNotice
  contentPacks: {
    commands: Pick<PluginService['contentPacks']['commands'], 'preview'>
    vmRecipes: Pick<PluginService['contentPacks']['vmRecipes'], 'preview'>
  }
}
