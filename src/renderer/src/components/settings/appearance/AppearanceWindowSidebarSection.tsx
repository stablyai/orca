import type React from 'react'

import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { TilingModeRestartBanner } from './TilingModeRestartBanner'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { SettingsGroupDisclosure } from '../section-layout/SettingsGroupDisclosure'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import { getLayoutEntries } from './appearance-search'
import {
  getAlwaysShowSidebarHeaderControlsEntry,
  getSidebarEntries
} from './appearance-sidebar-search'

import { LeftSidebarAppearanceSetting } from './LeftSidebarAppearanceSetting'
import { AppearanceFileExplorerSettings } from './AppearanceFileExplorerSettings'
import { AppearanceSidebarAdvancedSettings } from './AppearanceSidebarAdvancedSettings'
import { AppearanceStatusBarSetting } from './AppearanceStatusBarSetting'
import { WorktreeCardStyleSetting } from './WorktreeCardStyleSetting'

import {
  matchesSettingsSearch,
  normalizeSettingsSearchQuery,
  type SettingsSearchEntry
} from '../search/settings-search'
import { SidebarSectionsSetting } from './SidebarSectionsSetting'
import { AppRailExperimentalSetting } from '../../app-rail/AppRailExperimentalSetting'

type AppearanceWindowSidebarSectionProps = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
  tilingWindowModeEntry?: SettingsSearchEntry
  /** Absent unless Tinted was on during this Settings visit. */
  leftSidebarAppearanceEntry?: SettingsSearchEntry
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
  leftSidebarAppearanceEntry,
  worktreeCardStyleEntry,
  workspaceCardLayoutEntry,
  forceVisiblePrimary = false
}: AppearanceWindowSidebarSectionProps): React.JSX.Element {
  const t = useTranslate()
  const searchQuery = useAppStoreKey('settingsSearchQuery')
  const isSearching = normalizeSettingsSearchQuery(searchQuery).length > 0
  const sidebarEntries = getSidebarEntries(t)
  const layoutEntries = getLayoutEntries(t)
  const alwaysShowHeaderControlsEntry = getAlwaysShowSidebarHeaderControlsEntry(t)
  const sidebarAdvancedMatches = matchesSettingsSearch(searchQuery, [
    ...(workspaceCardLayoutEntry ? [workspaceCardLayoutEntry] : []),
    ...sidebarEntries
  ])
  const fileExplorerAdvancedMatches = matchesSettingsSearch(searchQuery, layoutEntries)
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
      {leftSidebarAppearanceEntry ? (
        <SearchableSetting
          {...leftSidebarAppearanceEntry}
          className="space-y-2"
          forceVisible={forceVisiblePrimary}
        >
          <LeftSidebarAppearanceSetting settings={settings} updateSettings={updateSettings} />
        </SearchableSetting>
      ) : null}

      <SidebarSectionsSetting
        settings={settings}
        updateSettings={updateSettings}
        forceVisible={forceVisiblePrimary}
      />

      <SearchableSetting
        id="sidebar-header-buttons"
        {...alwaysShowHeaderControlsEntry}
        forceVisible={forceVisiblePrimary}
      >
        <SettingsSwitchRow
          label={alwaysShowHeaderControlsEntry.title}
          description={alwaysShowHeaderControlsEntry.description}
          checked={settings.alwaysShowSidebarHeaderControls === true}
          onChange={() =>
            updateSettings({
              alwaysShowSidebarHeaderControls: settings.alwaysShowSidebarHeaderControls !== true
            })
          }
        />
      </SearchableSetting>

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

      <AppearanceStatusBarSetting forceVisible={forceVisiblePrimary} />

      {showAdvanced ? (
        <SettingsGroupDisclosure>
          {showSidebarAdvanced ? (
            <AppearanceSidebarAdvancedSettings
              settings={settings}
              updateSettings={updateSettings}
              workspaceCardLayoutEntry={workspaceCardLayoutEntry}
            />
          ) : null}

          {showFileExplorerAdvanced ? (
            <AppearanceFileExplorerSettings settings={settings} updateSettings={updateSettings} />
          ) : null}
        </SettingsGroupDisclosure>
      ) : null}
    </>
  )
}
