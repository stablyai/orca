import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
import {
  getEffectiveThreadDoneAfterDays,
  MAX_THREAD_DONE_AFTER_DAYS,
  MIN_THREAD_DONE_AFTER_DAYS
} from '#shared/threads/thread-inactivity'
import {
  NumberField,
  SettingsRow,
  SettingsSegmentedControl,
  SettingsSwitchRow
} from '../form-controls/SettingsFormControls'
import type { SettingsSearchEntry } from '../search/settings-search'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { SettingsGroupSubsection } from '../section-layout/SettingsGroup'
import {
  getShowPinnedWorktreesInGroupsEntry,
  getSidebarEntries,
  getThreadInactivityEntry
} from './appearance-sidebar-search'

export function AppearanceSidebarAdvancedSettings({
  settings,
  updateSettings,
  workspaceCardLayoutEntry
}: {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
  /** Absent when the drawn cards ignore the layout. */
  workspaceCardLayoutEntry?: SettingsSearchEntry
}): React.JSX.Element {
  const t = useTranslate()
  const sidebarEntries = getSidebarEntries(t)
  const pinnedInGroupsEntry = getShowPinnedWorktreesInGroupsEntry(t)
  const threadInactivityEntry = getThreadInactivityEntry(t)

  return (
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
                  appStoreActions.setWorktreeCardMode(value === 'compact' ? 'Compact' : 'Default')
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
          label={t('auto.components.settings.AppearancePane.e0f9902e18', 'Show Tasks button')}
          checked={settings.showTasksButton !== false}
          onChange={() =>
            updateSettings({ showTasksButton: !(settings.showTasksButton !== false) })
          }
        />
      </SearchableSetting>

      <SearchableSetting
        title={t('auto.components.settings.AppearancePane.7be0027489', 'Show Automations button')}
        description={sidebarEntries[1]?.description}
        keywords={sidebarEntries[1]?.keywords}
      >
        <SettingsSwitchRow
          label={t('auto.components.settings.AppearancePane.7be0027489', 'Show Automations button')}
          checked={settings.showAutomationsButton !== false}
          onChange={() =>
            updateSettings({
              showAutomationsButton: !(settings.showAutomationsButton !== false)
            })
          }
        />
      </SearchableSetting>

      <SearchableSetting
        title={t('auto.components.settings.AppearancePane.d2b4ddbea0', 'Show Orca Mobile button')}
        description={sidebarEntries[2]?.description}
        keywords={sidebarEntries[2]?.keywords}
      >
        <SettingsSwitchRow
          label={t('auto.components.settings.AppearancePane.d2b4ddbea0', 'Show Orca Mobile button')}
          // Explain the remaining Settings route so hiding the shortcut cannot imply feature removal.
          description={t(
            'auto.components.settings.AppearancePane.61d842eca0',
            'Orca Mobile stays in Settings > Mobile when hidden from the sidebar.'
          )}
          checked={settings.showMobileButton === true}
          onChange={() => updateSettings({ showMobileButton: settings.showMobileButton !== true })}
        />
      </SearchableSetting>

      <SearchableSetting
        title={pinnedInGroupsEntry.title}
        description={pinnedInGroupsEntry.description}
        keywords={pinnedInGroupsEntry.keywords}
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

      <SearchableSetting
        id="appearance-thread-done-after"
        title={threadInactivityEntry.title}
        description={threadInactivityEntry.description}
        keywords={threadInactivityEntry.keywords}
      >
        <NumberField
          label={threadInactivityEntry.title}
          description={threadInactivityEntry.description}
          value={getEffectiveThreadDoneAfterDays(settings.threadDoneAfterDays)}
          min={MIN_THREAD_DONE_AFTER_DAYS}
          max={MAX_THREAD_DONE_AFTER_DAYS}
          step={1}
          integer
          suffix={t('settings.appearance.threadDoneAfter.daysSuffix', 'days')}
          onChange={(threadDoneAfterDays) => updateSettings({ threadDoneAfterDays })}
        />
      </SearchableSetting>
    </SettingsGroupSubsection>
  )
}
