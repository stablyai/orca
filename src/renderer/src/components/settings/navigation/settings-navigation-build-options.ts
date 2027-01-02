import type { ProjectGroupSettingsEntry } from '../repository/hooks/use-supported-group-hook-settings'
import type { ProjectGroupingModel } from '#shared/sidebar-list/sections/project-section-grouping'
import type { Repo } from '#shared/repository/repo-types'
import type { Bot } from '#shared/bot-types'
import type { OptInOnlyExperimentVisibility } from '../advanced/experimental-search'

export type SettingsNavigationBuildOptions = {
  isMac: boolean
  isWindows: boolean
  isLocalWindowsHost: boolean
  isWebClient: boolean
  /** Settings › Bots › Enable bots. */
  botsEnabled: boolean
  hostQueuesMessages: boolean
  typedChatPermissions?: boolean
  /** Agents open in a terminal by default, which is where Prompt history is offered. */
  showPromptHistory: boolean
  managedBrowserCreationEnabled: boolean
  mobileEmulatorCreationEnabled: boolean
  showWorkspaceCardLayout: boolean
  showPluginIconTheme?: boolean
  worktreeCardStyleInSettings: boolean
  sidebarAppearanceInSettings: boolean
  /** Frozen cohort: only profiles from before the new default keep the Floating Workspace section. */
  floatingWorkspaceInSettings: boolean
  /** From the keybinding snapshot, so Shortcuts search matches the listed rows. */
  floatingWorkspaceShortcutsActive: boolean
  /** Frozen cohort: new profiles never see the Workspace board, so its shortcut row is gone too. */
  workspaceBoardAvailable?: boolean
  skillsPageAvailable?: boolean
  isDev: boolean
  /** Opt-in-only experiments stay searchable only while the user has them on. */
  optInOnlyExperiments: OptInOnlyExperimentVisibility
  isLinearConnected: boolean
  /** Signed-in desktop with the server's `account.selfDelete` capability flag. */
  accountSelfDeleteAvailable?: boolean
  /** This computer or the default host serves `mcpServers.*`. */
  mcpServersAvailable?: boolean
  /** At least one remote host is configured or a default worktree host is saved. */
  defaultWorktreeHostAvailable?: boolean
  /** Settings › Agents › Prompt cache timer is enabled, revealing Timer duration. */
  promptCacheTimerEnabled?: boolean
  /** Desktop client viewing local accounts, where ZCode CLI setup is rendered. */
  showZcodeCliSetup?: boolean
  /** False on a WSL host, whose Accounts page has no automatic switching row. */
  showAutomaticAccountSwitching?: boolean
  /** Desktop client viewing local notifications, where NotificationsPane replaces ServerNotificationsPane. */
  showLocalNotifications?: boolean
  showLocalBrowserSettings?: boolean
  /** Opt-in idle auto-restart row is shown in General › Updates. */
  showAutoRestartAfterUpdate?: boolean
  /** Update delay row is shown in General › Updates. */
  showUpdateDelay?: boolean
  showSettingsFile?: boolean
  /** General › Updates lists paired remote servers, or will once Orca web has checked them. */
  showRemoteServerUpdates?: boolean
  /** General › Updates has rows to show; false on Orca web without a server. */
  showUpdatesHeading?: boolean
  /** Name of the picked server, when it can restart itself onto an update. */
  selfUpdatingServerLabel?: string
  projectGroups?: readonly ProjectGroupSettingsEntry[]
  repos: readonly Repo[]
  bots: readonly Bot[]
  projectGrouping?: ProjectGroupingModel
}
