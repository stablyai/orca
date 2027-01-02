import {
  getRuntimeEnvironmentsSearchEntry,
  getWebRuntimeEnvironmentsSearchEntry
} from '@/components/settings/runtime-environments/catalog/runtime-environments-search'
import { getTerminalPaneSearchEntries } from '@/components/settings/terminal/terminal-search'
import type { SettingsNavSection } from '@/components/settings/navigation/settings-navigation-types'
import { getSettingsPageDefinition } from './settings-pages'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type { Repo } from '#shared/repository/repo-types'
import {
  buildBotSettingsSections,
  buildBotsPageSettingsSections
} from './settings-navigation-bots-sections'
import type { SettingsNavigationBuildOptions } from './settings-navigation-build-options'
import {
  buildCapabilitySettingsSections,
  buildSetupSettingsSections
} from './settings-navigation-capability-sections'
import { buildInterfaceSettingsSections } from './settings-navigation-interface-sections'
import {
  buildProjectSettingsSections,
  buildRemoteSettingsSections
} from './settings-navigation-remote-sections'
import { buildWorkflowSettingsSections } from './settings-navigation-workflow-sections'

export function buildSettingsNavigationMetadata(
  {
    isMac,
    isWindows,
    isLocalWindowsHost = isWindows,
    isWindowsTerminalHost = isWindows,
    isWebClient,
    botsEnabled = true,
    hostQueuesMessages = false,
    typedChatPermissions = false,
    showPromptHistory = true,
    managedBrowserCreationEnabled = !isWebClient,
    mobileEmulatorCreationEnabled = !isWebClient,
    showWorkspaceCardLayout = true,
    showPluginIconTheme = false,
    worktreeCardStyleInSettings = false,
    sidebarAppearanceInSettings = false,
    floatingWorkspaceInSettings = false,
    floatingWorkspaceShortcutsActive = false,
    workspaceBoardAvailable = true,
    skillsPageAvailable = false,
    isDev = import.meta.env.DEV,
    showAgentDashboardExperiment = false,
    isLinearConnected = false,
    accountSelfDeleteAvailable = false,
    mcpServersAvailable = false,
    defaultWorktreeHostAvailable = false,
    promptCacheTimerEnabled = false,
    showZcodeCliSetup = !isWebClient,
    showAutomaticAccountSwitching = true,
    showLocalNotifications = !isWebClient,
    showLocalBrowserSettings = !isWebClient,
    showAutoRestartAfterUpdate = true,
    showUpdateDelay = true,
    showSettingsFile = false,
    showRemoteServerUpdates = false,
    showUpdatesHeading = true,
    selfUpdatingServerLabel,
    repos,
    bots = [],
    projectGroups,
    projectGrouping
  }: Partial<Omit<SettingsNavigationBuildOptions, 'optInOnlyExperiments'>> &
    Pick<SettingsNavigationBuildOptions, 'isMac' | 'isWindows' | 'isWebClient' | 'repos'> & {
      showAgentDashboardExperiment?: boolean
      /** Whether the default host Settings describes runs Windows terminals. */
      isWindowsTerminalHost?: boolean
    },
  t: Translate = translate
): SettingsNavSection[] {
  const terminalPaneSearchEntries = getTerminalPaneSearchEntries(
    { isWindows, isLocalWindowsHost, isWindowsTerminalHost, isMac },
    t
  )
  const runtimeEnvironmentsSearchEntry = isWebClient
    ? getWebRuntimeEnvironmentsSearchEntry()
    : getRuntimeEnvironmentsSearchEntry()
  const reposById = new Map<string, Repo>()
  for (const repo of repos) {
    if (!reposById.has(repo.id)) {
      reposById.set(repo.id, repo)
    }
  }
  const options: SettingsNavigationBuildOptions = {
    isMac,
    isWindows,
    isLocalWindowsHost,
    isWebClient,
    botsEnabled,
    hostQueuesMessages,
    typedChatPermissions,
    showPromptHistory,
    managedBrowserCreationEnabled,
    mobileEmulatorCreationEnabled,
    showWorkspaceCardLayout,
    showPluginIconTheme,
    worktreeCardStyleInSettings,
    sidebarAppearanceInSettings,
    floatingWorkspaceInSettings,
    floatingWorkspaceShortcutsActive,
    workspaceBoardAvailable,
    skillsPageAvailable,
    isDev,
    optInOnlyExperiments: {
      agentDashboard: showAgentDashboardExperiment
    },
    isLinearConnected,
    accountSelfDeleteAvailable,
    mcpServersAvailable,
    defaultWorktreeHostAvailable,
    promptCacheTimerEnabled,
    showZcodeCliSetup,
    showAutomaticAccountSwitching,
    showLocalNotifications,
    showLocalBrowserSettings,
    showAutoRestartAfterUpdate,
    showUpdateDelay,
    showSettingsFile,
    showRemoteServerUpdates,
    showUpdatesHeading,
    selfUpdatingServerLabel,
    repos,
    bots,
    projectGroups,
    projectGrouping
  }

  return [
    ...buildCapabilitySettingsSections(options, t),
    ...buildSetupSettingsSections(options, t),
    ...buildBotsPageSettingsSections(options),
    ...buildWorkflowSettingsSections(options, terminalPaneSearchEntries, t),
    ...buildInterfaceSettingsSections(options, t),
    ...buildRemoteSettingsSections(options, runtimeEnvironmentsSearchEntry, t),
    // Directly above Projects, as bots sit above the projects in the sidebar.
    ...buildBotSettingsSections(options),
    ...buildProjectSettingsSections(options, reposById, t)
  ].map((section) => {
    const page = getSettingsPageDefinition(section.id)
    const pageTitle =
      page &&
      (page.id !== 'skills-mcp' || skillsPageAvailable) &&
      t(page.titleKey, page.titleDefault)
    return pageTitle && pageTitle !== section.title
      ? { ...section, searchKeywords: [...(section.searchKeywords ?? []), pageTitle] }
      : section
  })
}
