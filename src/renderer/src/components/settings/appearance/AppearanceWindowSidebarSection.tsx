import type React from 'react'

import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { TilingModeRestartBanner } from './TilingModeRestartBanner'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { SettingsGroupDisclosure } from '../section-layout/SettingsGroupDisclosure'
import { SettingsGroupNestedRows, SettingsGroupSubsection } from '../section-layout/SettingsGroup'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  SettingsRow,
  SettingsSegmentedControl,
  SettingsSwitchRow
} from '../form-controls/SettingsFormControls'
import { useAvailableStatusBarToggles } from '../../status-bar/composition/use-available-status-bar-toggles'
import { getLayoutEntries, getFollowSymlinkedDirectoriesEntry } from './appearance-search'
import {
  getSidebarEntries,
  getLeftSidebarAppearanceEntry,
  getShowPinnedWorktreesInGroupsEntry
} from './appearance-sidebar-search'
import { getStatusBarToggles } from './appearance-status-bar-search'
import {
  getUsagePercentageDisplayEntry,
  USAGE_PERCENTAGE_DISPLAY_SETTING_ID
} from './appearance-usage-percentage-search'
import {
  getStatusBarShowBothQuotasEntry,
  STATUS_BAR_SHOW_BOTH_QUOTAS_SETTING_ID
} from './appearance-status-bar-show-both-quotas-search'

import { LeftSidebarAppearanceSetting } from './LeftSidebarAppearanceSetting'
import { getStatusBarUsageFormatEntry } from './appearance-status-bar-usage-format-search'
import { StatusBarUsageFormatSetting } from './StatusBarUsageFormatSetting'
import { AppearanceStatusBarToggles } from './AppearanceStatusBarToggles'
import { WorktreeCardStyleSetting } from './WorktreeCardStyleSetting'

import { useTranslate } from '@/i18n/use-translate'
import {
  matchesSettingsSearch,
  normalizeSettingsSearchQuery,
  type SettingsSearchEntry
} from '../search/settings-search'
import { SidebarSectionsSetting } from './SidebarSectionsSetting'
import { AppRailExperimentalSetting } from '../../app-rail/AppRailExperimentalSetting'
import { appStoreActions } from '@/store/actions'

type AppearanceWindowSidebarSectionProps = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
  tilingWindowModeEntry?: SettingsSearchEntry
  worktreeCardStyleEntry?: SettingsSearchEntry
  /** Absent when the drawn cards ignore the layout. */
  workspaceCardLayoutEntry?: SettingsSearchEntry
  forceVisiblePrimary?: boolean
}

/** Window & Sidebar appearance section: sidebar/chrome appearance, status bar controls, and layout advanced settings. */
export function AppearanceWindowSidebarSection({
  settings,
  updateSettings,
  tilingWindowModeEntry,
  worktreeCardStyleEntry,
  workspaceCardLayoutEntry,
  forceVisiblePrimary = false
}: AppearanceWindowSidebarSectionProps): React.JSX.Element {
  const t = useTranslate()
  const searchQuery = useAppStoreKey('settingsSearchQuery')
  const isSearching = normalizeSettingsSearchQuery(searchQuery).length > 0
  const statusBarItems = useAppStoreKey('statusBarItems')
  const toggleStatusBarItem = appStoreActions.toggleStatusBarItem
  const usagePercentageDisplay = useAppStoreKey('usagePercentageDisplay')
  const setUsagePercentageDisplay = appStoreActions.setUsagePercentageDisplay
  const statusBarShowBothQuotas = useAppStoreKey('statusBarShowBothQuotas')
  const setStatusBarShowBothQuotas = appStoreActions.setStatusBarShowBothQuotas
  const recordFeatureInteraction = appStoreActions.recordFeatureInteraction
  const setWorktreeCardMode = appStoreActions.setWorktreeCardMode
  const visibleStatusBarToggles = useAvailableStatusBarToggles(getStatusBarToggles())
  const usagePercentageDisplayEntry = getUsagePercentageDisplayEntry()
  const statusBarShowBothQuotasEntry = getStatusBarShowBothQuotasEntry()
  const statusBarUsageFormatEntry = getStatusBarUsageFormatEntry()
  const statusBarUsageFormat = useAppStoreKey('statusBarUsageFormat')
  const setStatusBarUsageFormat = appStoreActions.setStatusBarUsageFormat
  const leftSidebarAppearanceEntry = getLeftSidebarAppearanceEntry()
  const sidebarEntries = getSidebarEntries()
  const layoutEntries = getLayoutEntries()
  const followSymlinkEntry = getFollowSymlinkedDirectoriesEntry(t)
  const statusBarTitle = t('auto.components.settings.AppearancePane.3a5d06686d', 'Status bar')
  const statusBarDescription = t(
    'auto.components.settings.AppearancePane.statusBarDescription',
    'Choose which indicators to show.'
  )
  const statusBarKeywords = ['status bar', 'indicators']
  const statusBarSectionMatches = matchesSettingsSearch(searchQuery, {
    title: statusBarTitle,
    description: statusBarDescription,
    keywords: statusBarKeywords
  })
  const statusBarControlMatches =
    matchesSettingsSearch(searchQuery, usagePercentageDisplayEntry) ||
    matchesSettingsSearch(searchQuery, statusBarShowBothQuotasEntry) ||
    matchesSettingsSearch(searchQuery, statusBarUsageFormatEntry) ||
    visibleStatusBarToggles.some((toggle) =>
      matchesSettingsSearch(searchQuery, {
        title: toggle.title,
        description: toggle.description,
        keywords: toggle.keywords
      })
    )
  const sidebarAdvancedMatches = matchesSettingsSearch(searchQuery, [
    ...(workspaceCardLayoutEntry ? [workspaceCardLayoutEntry] : []),
    ...sidebarEntries
  ])
  const fileExplorerAdvancedMatches = matchesSettingsSearch(searchQuery, layoutEntries)
  const showStatusBarControls = !isSearching || statusBarSectionMatches || statusBarControlMatches
  const showSidebarAdvanced = !isSearching || sidebarAdvancedMatches
  const showFileExplorerAdvanced = !isSearching || fileExplorerAdvancedMatches
  const showAdvanced = showSidebarAdvanced || showFileExplorerAdvanced
  const hasNativeTitleBarOverlay = window.api?.ui?.hasNativeTitleBarOverlay
  const tilingModeRestartPending =
    typeof hasNativeTitleBarOverlay === 'boolean' &&
    (settings.linuxTilingWindowMode === true) !== !hasNativeTitleBarOverlay

  return (
    <>
      {tilingWindowModeEntry && (
        <SearchableSetting
          {...tilingWindowModeEntry}
          className="space-y-2"
          forceVisible={forceVisiblePrimary}
        >
          <SettingsSwitchRow
            label={tilingWindowModeEntry.title}
            description={tilingWindowModeEntry.description}
            checked={settings.linuxTilingWindowMode === true}
            onChange={() =>
              updateSettings({ linuxTilingWindowMode: settings.linuxTilingWindowMode !== true })
            }
          />
          {tilingModeRestartPending ? <TilingModeRestartBanner /> : null}
        </SearchableSetting>
      )}
      <SearchableSetting
        title={leftSidebarAppearanceEntry.title}
        description={leftSidebarAppearanceEntry.description}
        keywords={leftSidebarAppearanceEntry.keywords}
        className="space-y-2"
        forceVisible={forceVisiblePrimary}
      >
        <LeftSidebarAppearanceSetting settings={settings} updateSettings={updateSettings} />
      </SearchableSetting>

      <SidebarSectionsSetting
        settings={settings}
        updateSettings={updateSettings}
        forceVisible={forceVisiblePrimary}
      />

      <AppRailExperimentalSetting
        settings={settings}
        updateSettings={updateSettings}
        forceVisible={forceVisiblePrimary}
      />

      {worktreeCardStyleEntry ? (
        <WorktreeCardStyleSetting
          entry={worktreeCardStyleEntry}
          settings={settings}
          updateSettings={updateSettings}
          forceVisible={forceVisiblePrimary}
        />
      ) : null}

      <SearchableSetting
        title={statusBarTitle}
        keywords={statusBarKeywords}
        forceVisible={forceVisiblePrimary || statusBarSectionMatches || statusBarControlMatches}
      >
        <SettingsRow label={statusBarTitle} description={statusBarDescription} control={null} />
        {showStatusBarControls ? (
          <SettingsGroupNestedRows>
            <SearchableSetting
              id={USAGE_PERCENTAGE_DISPLAY_SETTING_ID}
              title={usagePercentageDisplayEntry.title}
              description={usagePercentageDisplayEntry.description}
              keywords={usagePercentageDisplayEntry.keywords}
            >
              <SettingsRow
                label={usagePercentageDisplayEntry.title}
                description={usagePercentageDisplayEntry.description}
                control={
                  <SettingsSegmentedControl
                    ariaLabel={usagePercentageDisplayEntry.title}
                    value={usagePercentageDisplay}
                    onChange={setUsagePercentageDisplay}
                    options={[
                      {
                        value: 'used',
                        label: t(
                          'auto.components.settings.AppearanceWindowSidebarSection.usagePercentageDisplayUsed',
                          'Used'
                        )
                      },
                      {
                        value: 'remaining',
                        label: t(
                          'auto.components.settings.AppearanceWindowSidebarSection.usagePercentageDisplayRemaining',
                          'Remaining'
                        )
                      }
                    ]}
                  />
                }
              />
            </SearchableSetting>

            <SearchableSetting
              id={STATUS_BAR_SHOW_BOTH_QUOTAS_SETTING_ID}
              title={statusBarShowBothQuotasEntry.title}
              description={statusBarShowBothQuotasEntry.description}
              keywords={statusBarShowBothQuotasEntry.keywords}
            >
              <SettingsSwitchRow
                label={statusBarShowBothQuotasEntry.title}
                description={statusBarShowBothQuotasEntry.description}
                checked={statusBarShowBothQuotas}
                onChange={setStatusBarShowBothQuotas}
              />
            </SearchableSetting>

            <SearchableSetting
              title={statusBarUsageFormatEntry.title}
              description={statusBarUsageFormatEntry.description}
              keywords={statusBarUsageFormatEntry.keywords}
              className="space-y-2"
            >
              <StatusBarUsageFormatSetting
                format={statusBarUsageFormat}
                onChange={setStatusBarUsageFormat}
              />
            </SearchableSetting>

            <AppearanceStatusBarToggles
              toggles={visibleStatusBarToggles}
              statusBarItems={statusBarItems}
              toggleStatusBarItem={toggleStatusBarItem}
              recordFeatureInteraction={recordFeatureInteraction}
            />
          </SettingsGroupNestedRows>
        ) : null}
      </SearchableSetting>

      {showAdvanced ? (
        <SettingsGroupDisclosure>
          {showSidebarAdvanced ? (
            <SettingsGroupSubsection
              title={t('auto.components.settings.AppearancePane.dc29f3cc0d', 'Sidebar')}
            >
              {workspaceCardLayoutEntry ? (
                <SearchableSetting
                  title={workspaceCardLayoutEntry.title}
                  description={workspaceCardLayoutEntry.description}
                  keywords={workspaceCardLayoutEntry.keywords}
                >
                  <SettingsRow
                    label={workspaceCardLayoutEntry.title}
                    description={workspaceCardLayoutEntry.description}
                    control={
                      <SettingsSegmentedControl
                        value={settings.compactWorktreeCards ? 'compact' : 'detailed'}
                        onChange={(value) =>
                          setWorktreeCardMode(value === 'compact' ? 'Compact' : 'Default')
                        }
                        ariaLabel={workspaceCardLayoutEntry.title}
                        options={[
                          {
                            value: 'detailed',
                            label: t(
                              'auto.components.sidebar.SidebarWorkspaceOptionsMenu.cc17bd443b',
                              'Detailed'
                            )
                          },
                          {
                            value: 'compact',
                            label: t(
                              'auto.components.sidebar.SidebarWorkspaceOptionsMenu.25105b28cb',
                              'Compact'
                            )
                          }
                        ]}
                      />
                    }
                  />
                </SearchableSetting>
              ) : null}

              <SearchableSetting
                title={t('auto.components.settings.AppearancePane.e0f9902e18', 'Show Tasks button')}
                description={sidebarEntries[0]?.description}
                keywords={sidebarEntries[0]?.keywords}
              >
                <SettingsSwitchRow
                  label={t(
                    'auto.components.settings.AppearancePane.e0f9902e18',
                    'Show Tasks button'
                  )}
                  checked={settings.showTasksButton !== false}
                  onChange={() =>
                    updateSettings({ showTasksButton: !(settings.showTasksButton !== false) })
                  }
                />
              </SearchableSetting>

              <SearchableSetting
                title={t(
                  'auto.components.settings.AppearancePane.7be0027489',
                  'Show Automations button'
                )}
                description={sidebarEntries[1]?.description}
                keywords={sidebarEntries[1]?.keywords}
              >
                <SettingsSwitchRow
                  label={t(
                    'auto.components.settings.AppearancePane.7be0027489',
                    'Show Automations button'
                  )}
                  checked={settings.showAutomationsButton !== false}
                  onChange={() =>
                    updateSettings({
                      showAutomationsButton: !(settings.showAutomationsButton !== false)
                    })
                  }
                />
              </SearchableSetting>

              <SearchableSetting
                title={t(
                  'auto.components.settings.AppearancePane.d2b4ddbea0',
                  'Show Orca Mobile button'
                )}
                description={sidebarEntries[2]?.description}
                keywords={sidebarEntries[2]?.keywords}
              >
                <SettingsSwitchRow
                  label={t(
                    'auto.components.settings.AppearancePane.d2b4ddbea0',
                    'Show Orca Mobile button'
                  )}
                  // Explain the remaining Toolbox route so hiding the shortcut cannot imply feature removal.
                  description={t(
                    'auto.components.settings.AppearancePane.61d842eca0',
                    'Orca Mobile stays in Toolbox when hidden from the sidebar.'
                  )}
                  checked={settings.showMobileButton === true}
                  onChange={() =>
                    updateSettings({ showMobileButton: settings.showMobileButton !== true })
                  }
                />
              </SearchableSetting>

              <SearchableSetting
                title={getShowPinnedWorktreesInGroupsEntry().title}
                description={getShowPinnedWorktreesInGroupsEntry().description}
                keywords={getShowPinnedWorktreesInGroupsEntry().keywords}
              >
                <SettingsSwitchRow
                  label={t(
                    'auto.components.settings.AppearancePane.showPinnedWorktreesInGroups.title',
                    'Keep pinned worktrees in their lists'
                  )}
                  // This opt-in duplicates pinned worktrees into natural groups while preserving Pinned.
                  description={t(
                    'auto.components.settings.AppearancePane.showPinnedWorktreesInGroups.description',
                    'Show pinned worktrees in All, Project, Status and PR as well as Pinned.'
                  )}
                  checked={settings.showPinnedWorktreesInGroups === true}
                  onChange={() =>
                    updateSettings({
                      showPinnedWorktreesInGroups: !(settings.showPinnedWorktreesInGroups === true)
                    })
                  }
                />
              </SearchableSetting>
            </SettingsGroupSubsection>
          ) : null}

          {showFileExplorerAdvanced ? (
            <SettingsGroupSubsection
              title={t('auto.components.settings.AppearancePane.8e374ce9a3', 'File explorer')}
            >
              <SearchableSetting
                title={
                  layoutEntries[0]?.title ??
                  t('auto.components.settings.AppearancePane.7e958ee950', 'Show Git-ignored files')
                }
                description={layoutEntries[0]?.description}
                keywords={layoutEntries[0]?.keywords}
              >
                <SettingsSwitchRow
                  label={t(
                    'auto.components.settings.AppearancePane.7e958ee950',
                    'Show Git-ignored files'
                  )}
                  description={t(
                    'auto.components.settings.AppearancePane.gitIgnoredGlossary',
                    'Files matched by .gitignore.'
                  )}
                  checked={settings.showGitIgnoredFiles ?? true}
                  onChange={() =>
                    updateSettings({
                      showGitIgnoredFiles: !(settings.showGitIgnoredFiles ?? true)
                    })
                  }
                />
              </SearchableSetting>
              <SearchableSetting {...followSymlinkEntry}>
                <SettingsSwitchRow
                  label={followSymlinkEntry.title}
                  description={followSymlinkEntry.description}
                  checked={settings.followSymlinkedDirectories ?? false}
                  onChange={() =>
                    updateSettings({
                      followSymlinkedDirectories: !settings.followSymlinkedDirectories
                    })
                  }
                />
              </SearchableSetting>
            </SettingsGroupSubsection>
          ) : null}
        </SettingsGroupDisclosure>
      ) : null}
    </>
  )
}
