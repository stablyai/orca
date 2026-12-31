import type { DesktopCore } from '../../core-desktop/desktop-core'
import type { KeybindingService } from '../../keybindings/keybinding-service'

export type PluginStartupState = Pick<
  DesktopCore,
  | 'runtime'
  | 'pluginService'
  | 'ensurePluginsInitialized'
  | 'stopLazyPluginWatchers'
  | 'pendingPluginInitialization'
  | 'pendingDisabledPluginAutomationPersistence'
  | 'onPluginsInitialized'
  | 'stopTeamPluginPolicy'
  | 'pluginKillListService'
  | 'pluginInstallStatsService'
  | 'pluginMarketplaceService'
  | 'pluginMarketplaceInstaller'
  | 'ensurePluginMarketplaceServices'
  | 'pluginAutoUpdater'
  | 'pluginUpdateReviewNotices'
> & {
  keybindings: Pick<
    KeybindingService,
    'getOverrides' | 'committedFloatingWorkspaceShortcutsActive'
  > | null
}
