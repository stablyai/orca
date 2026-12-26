import { STATUS_BAR_SIZES } from '#shared/status-bar/status-bar-size'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useAvailableStatusBarToggles } from '../../status-bar/composition/use-available-status-bar-toggles'
import { SettingsRow, SettingsSegmentedControl } from '../form-controls/SettingsFormControls'
import { matchesSettingsSearch, normalizeSettingsSearchQuery } from '../search/settings-search'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { SettingsGroupNestedRows } from '../section-layout/SettingsGroup'
import { AppearanceStatusBarToggles } from './AppearanceStatusBarToggles'
import { StatusBarUsageFormatSetting } from './StatusBarUsageFormatSetting'
import { getStatusBarSizeEntry, getStatusBarToggles } from './appearance-status-bar-search'
import { getStatusBarUsageFormatEntry } from './appearance-status-bar-usage-format-search'
import {
  getUsagePercentageDisplayEntry,
  USAGE_PERCENTAGE_DISPLAY_SETTING_ID
} from './appearance-usage-percentage-search'

export function AppearanceStatusBarSetting({
  forceVisible
}: {
  forceVisible: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const searchQuery = useAppStoreKey('settingsSearchQuery')
  const statusBarItems = useAppStoreKey('statusBarItems')
  const statusBarSize = useAppStoreKey('statusBarSize')
  const usagePercentageDisplay = useAppStoreKey('usagePercentageDisplay')
  const usageFormat = useAppStoreKey('statusBarUsageFormat')
  const visibleToggles = useAvailableStatusBarToggles(getStatusBarToggles())
  const sizeEntry = getStatusBarSizeEntry(t)
  const percentageEntry = getUsagePercentageDisplayEntry()
  const usageFormatEntry = getStatusBarUsageFormatEntry()
  const title = t('auto.components.settings.AppearancePane.3a5d06686d', 'Status bar')
  const description = t(
    'auto.components.settings.AppearancePane.statusBarDescription',
    'Choose which indicators to show.'
  )
  const keywords = ['status bar', 'indicators']
  const sectionMatches = matchesSettingsSearch(searchQuery, {
    title,
    description,
    keywords
  })
  const controlMatches =
    matchesSettingsSearch(searchQuery, sizeEntry) ||
    matchesSettingsSearch(searchQuery, percentageEntry) ||
    matchesSettingsSearch(searchQuery, usageFormatEntry) ||
    visibleToggles.some((toggle) =>
      matchesSettingsSearch(searchQuery, {
        title: toggle.title,
        description: toggle.description,
        keywords: toggle.keywords
      })
    )
  const showControls =
    normalizeSettingsSearchQuery(searchQuery).length === 0 || sectionMatches || controlMatches

  return (
    <SearchableSetting
      title={title}
      keywords={keywords}
      forceVisible={forceVisible || sectionMatches || controlMatches}
    >
      <SettingsRow label={title} description={description} control={null} />
      {showControls ? (
        <SettingsGroupNestedRows>
          <SearchableSetting {...sizeEntry}>
            <SettingsRow
              label={sizeEntry.title}
              description={sizeEntry.description}
              control={
                <SettingsSegmentedControl
                  ariaLabel={sizeEntry.title}
                  value={statusBarSize}
                  onChange={appStoreActions.setStatusBarSize}
                  options={STATUS_BAR_SIZES.map((value) => ({ value, label: `${value}%` }))}
                />
              }
            />
          </SearchableSetting>

          <SearchableSetting
            id={USAGE_PERCENTAGE_DISPLAY_SETTING_ID}
            title={percentageEntry.title}
            description={percentageEntry.description}
            keywords={percentageEntry.keywords}
          >
            <SettingsRow
              label={percentageEntry.title}
              description={percentageEntry.description}
              control={
                <SettingsSegmentedControl
                  ariaLabel={percentageEntry.title}
                  value={usagePercentageDisplay}
                  onChange={appStoreActions.setUsagePercentageDisplay}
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
            title={usageFormatEntry.title}
            description={usageFormatEntry.description}
            keywords={usageFormatEntry.keywords}
            className="space-y-2"
          >
            <StatusBarUsageFormatSetting
              format={usageFormat}
              onChange={appStoreActions.setStatusBarUsageFormat}
            />
          </SearchableSetting>

          <AppearanceStatusBarToggles
            toggles={visibleToggles}
            statusBarItems={statusBarItems}
            toggleStatusBarItem={appStoreActions.toggleStatusBarItem}
            recordFeatureInteraction={appStoreActions.recordFeatureInteraction}
          />
        </SettingsGroupNestedRows>
      ) : null}
    </SearchableSetting>
  )
}
