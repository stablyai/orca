import { useId } from 'react'
import { getProviderDisplayName } from '#shared/agent-usage/display/usage-provider-windows'
import type { StatusBarItem } from '#shared/ui-chrome/ui-chrome-types'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { StatusBarUsageArea } from '../../status-bar/StatusBarUsageArea'
import { USAGE_PROVIDER_KEYS } from '../../status-bar/usage/owner-usage-rate-limits'
import { useStatusBarUsageView } from '../../status-bar/usage/status-bar-usage-view'
import { SettingsRow, SettingsSegmentedControl } from '../form-controls/SettingsFormControls'
import { matchesSettingsSearch, normalizeSettingsSearchQuery } from '../search/settings-search'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { SettingsGroupNestedRows } from '../section-layout/SettingsGroup'
import {
  AppearanceStatusBarProviders,
  AppearanceStatusBarToggles,
  isUsageStatusBarProvider,
  type UsageStatusBarToggleEntry
} from './AppearanceStatusBarToggles'
import { useInstalledUsageProviders } from './use-installed-usage-providers'
import { StatusBarUsageFormatSetting } from './StatusBarUsageFormatSetting'
import { getStatusBarToggles } from './appearance-status-bar-search'
import { getStatusBarUsageFormatEntry } from './appearance-status-bar-usage-format-search'
import {
  getUsagePercentageDisplayEntry,
  USAGE_PERCENTAGE_DISPLAY_SETTING_ID
} from './appearance-usage-percentage-search'

function AppearanceStatusBarPreview(props: {
  listedProviders: readonly UsageStatusBarToggleEntry[]
  statusBarItems: readonly StatusBarItem[]
}): React.JSX.Element | null {
  const { listedProviders, statusBarItems } = props
  const t = useTranslate()
  const labelId = useId()
  const view = useStatusBarUsageView()
  if (!view) {
    return null
  }
  const { rateLimits, remoteUnreachable } = view.ownerUsage
  const rosterIds = new Set(view.rosterProviders.map((p) => p.provider))
  const settledIds = new Set(
    USAGE_PROVIDER_KEYS.flatMap((k) => {
      const r = rateLimits[k]
      return r && r.status !== 'idle' && r.status !== 'fetching' ? [r.provider] : []
    })
  )
  const noUsageNames =
    view.isEmptyUsageState || remoteUnreachable
      ? []
      : listedProviders.flatMap(({ id }) =>
          statusBarItems.includes(id) && settledIds.has(id) && !rosterIds.has(id)
            ? [getProviderDisplayName(id)]
            : []
        )

  return (
    <div className="py-[9px]">
      <div id={labelId} className="mb-1.5 text-2xs leading-4 text-muted-foreground">
        {t('auto.components.settings.StatusBarUsageFormatSetting.previewLabel', 'Preview')}
      </div>
      <div
        role="group"
        aria-labelledby={labelId}
        className="flex h-6 min-h-6 items-center overflow-clip whitespace-nowrap rounded-md bg-shell-frame px-3.5 text-xs select-none ring-1 ring-inset ring-border"
      >
        <StatusBarUsageArea view={view} />
      </div>
      {noUsageNames.length > 0 ? (
        <div className="mt-1 text-2xs leading-4 text-muted-foreground">
          {`${t('auto.components.status.bar.UsageRosterPanel.noUsageData', 'No usage data')}: ${noUsageNames.join(', ')}`}
        </div>
      ) : null}
    </div>
  )
}

export function AppearanceStatusBarSetting({
  forceVisible
}: {
  forceVisible: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const searchQuery = useAppStoreKey('settingsSearchQuery')
  const statusBarItems = useAppStoreKey('statusBarItems')
  const usagePercentageDisplay = useAppStoreKey('usagePercentageDisplay')
  const overrides = useAppStoreKey('usagePercentageDisplayByProvider')
  const usageFormat = useAppStoreKey('statusBarUsageFormat')
  const allToggles = getStatusBarToggles(t)
  const { providers, enabledProviders, isDetecting, noAgentsDetected } =
    useInstalledUsageProviders(allToggles)
  const otherToggles = allToggles.filter((toggle) => !isUsageStatusBarProvider(toggle.id))
  const hasProvidersBlock = isDetecting || noAgentsDetected || providers.length > 0
  const percentageEntry = getUsagePercentageDisplayEntry(t)
  const usageFormatEntry = getStatusBarUsageFormatEntry(t)
  const title = t('auto.components.settings.AppearancePane.3a5d06686d', 'Status bar')
  const description = t(
    'auto.components.settings.AppearancePane.statusBarDescription',
    'Choose which indicators to show.'
  )
  const providersTitle = t('settings.chat.providers.title', 'Providers')
  const keywords = ['status bar', 'indicators']
  const sectionMatches = matchesSettingsSearch(searchQuery, {
    title,
    description,
    keywords
  })
  const providerMatches =
    hasProvidersBlock &&
    (matchesSettingsSearch(searchQuery, { title: providersTitle }) ||
      providers.some((toggle) => matchesSettingsSearch(searchQuery, toggle)))
  const usageMatches =
    matchesSettingsSearch(searchQuery, percentageEntry) ||
    matchesSettingsSearch(searchQuery, usageFormatEntry) ||
    providerMatches
  const controlMatches =
    usageMatches || otherToggles.some((toggle) => matchesSettingsSearch(searchQuery, toggle))
  const noQuery = normalizeSettingsSearchQuery(searchQuery).length === 0
  const showControls = noQuery || sectionMatches || controlMatches

  return (
    <SearchableSetting
      title={title}
      keywords={keywords}
      forceVisible={forceVisible || sectionMatches || controlMatches}
    >
      <SettingsRow label={title} description={description} control={null} />
      {showControls ? (
        <SettingsGroupNestedRows>
          {noQuery || sectionMatches || usageMatches ? (
            <AppearanceStatusBarPreview
              listedProviders={enabledProviders}
              statusBarItems={statusBarItems}
            />
          ) : null}

          {hasProvidersBlock && (noQuery || sectionMatches || providerMatches) ? (
            <AppearanceStatusBarProviders
              title={providersTitle}
              providers={providers}
              statusBarItems={statusBarItems}
              isDetecting={isDetecting}
              noAgentsDetected={noAgentsDetected}
              toggleStatusBarItem={appStoreActions.toggleStatusBarItem}
              recordFeatureInteraction={appStoreActions.recordFeatureInteraction}
            />
          ) : null}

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
            {providers.map(({ id }) => (
              <SettingsRow
                key={id}
                label={getProviderDisplayName(id)}
                control={
                  <SettingsSegmentedControl<'default' | 'used' | 'remaining'>
                    size="sm"
                    ariaLabel={getProviderDisplayName(id)}
                    value={overrides[id] ?? 'default'}
                    onChange={(value) =>
                      appStoreActions.setProviderUsagePercentageDisplay(
                        id,
                        value === 'default' ? null : value
                      )
                    }
                    options={[
                      { value: 'default', label: t('agentPicker.effortDefault', 'Default') },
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
            ))}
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
            toggles={otherToggles}
            statusBarItems={statusBarItems}
            toggleStatusBarItem={appStoreActions.toggleStatusBarItem}
            recordFeatureInteraction={appStoreActions.recordFeatureInteraction}
          />
        </SettingsGroupNestedRows>
      ) : null}
    </SearchableSetting>
  )
}
