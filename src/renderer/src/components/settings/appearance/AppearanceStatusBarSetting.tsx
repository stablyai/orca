import { useId, useMemo } from 'react'
import { listedAgentIds } from '../../../../../shared/agent-launch/picker/agent-launch-picker-listing'
import { getProviderDisplayName } from '../../../../../shared/agent-usage/display/usage-provider-windows'
import type { StatusBarItem } from '../../../../../shared/ui-chrome/ui-chrome-types'
import { useTranslate } from '@/i18n/use-translate'
import { agentDetectionTargetForHost } from '@/lib/agent-session/launch/inventory/useAgentDetectionTarget'
import { useDetectedAgents } from '@/lib/agent-session/launch/inventory/useDetectedAgents'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { StatusBarUsageArea } from '../../status-bar/StatusBarUsageArea'
import { useStatusBarController } from '../../status-bar/composition/use-status-bar-controller'
import { USAGE_PROVIDER_KEYS } from '../../status-bar/usage/owner-usage-rate-limits'
import { useUsageMachine } from '../../status-bar/usage/use-usage-host-options'
import { SettingsRow, SettingsSegmentedControl } from '../form-controls/SettingsFormControls'
import { matchesSettingsSearch, normalizeSettingsSearchQuery } from '../search/settings-search'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { SettingsGroupNestedRows } from '../section-layout/SettingsGroup'
import {
  AppearanceStatusBarProviders,
  AppearanceStatusBarToggles,
  USAGE_STATUS_BAR_PROVIDER_AGENTS,
  isUsageStatusBarProvider,
  type UsageStatusBarToggleEntry
} from './AppearanceStatusBarToggles'
import { StatusBarUsageFormatSetting } from './StatusBarUsageFormatSetting'
import { getStatusBarToggles } from './appearance-status-bar-search'
import { getStatusBarUsageFormatEntry } from './appearance-status-bar-usage-format-search'
import {
  getUsagePercentageDisplayEntry,
  USAGE_PERCENTAGE_DISPLAY_SETTING_ID
} from './appearance-usage-percentage-search'

function AppearanceStatusBarPreview({
  listedProviders,
  statusBarItems
}: {
  listedProviders: readonly UsageStatusBarToggleEntry[]
  statusBarItems: readonly StatusBarItem[]
}): React.JSX.Element | null {
  const t = useTranslate()
  const labelId = useId()
  const controller = useStatusBarController(false)
  if (!controller) {
    return null
  }
  const { rateLimits, remoteUnreachable } = controller.ownerUsage
  const rosterIds = new Set(controller.rosterProviders.map((p) => p.provider))
  const settledIds = new Set(
    USAGE_PROVIDER_KEYS.flatMap((key) => {
      const reading = rateLimits[key]
      return reading && reading.status !== 'idle' && reading.status !== 'fetching'
        ? [reading.provider]
        : []
    })
  )
  const noUsageNames =
    controller.isEmptyUsageState || remoteUnreachable
      ? []
      : listedProviders
          .filter(
            (toggle) =>
              statusBarItems.includes(toggle.id) &&
              settledIds.has(toggle.id) &&
              !rosterIds.has(toggle.id)
          )
          .map((toggle) => getProviderDisplayName(toggle.id))

  return (
    <div className="py-[9px]">
      <div id={labelId} className="mb-1.5 text-2xs leading-4 text-muted-foreground">
        {t('auto.components.settings.StatusBarUsageFormatSetting.previewLabel', 'Preview')}
      </div>
      <div
        role="img"
        aria-labelledby={labelId}
        className="flex h-6 min-h-6 items-center overflow-clip whitespace-nowrap rounded-md bg-shell-frame px-3.5 text-xs select-none ring-1 ring-inset ring-border"
      >
        <div aria-hidden="true" inert className="flex min-w-0 flex-1 items-center">
          <StatusBarUsageArea controller={controller} preview />
        </div>
      </div>
      {noUsageNames.length > 0 ? (
        <div className="mt-1 text-2xs leading-4 text-muted-foreground">
          {t(
            'auto.components.settings.AppearanceStatusBarSetting.noUsageYet',
            'No usage yet: {{providers}}',
            { providers: noUsageNames.join(', ') }
          )}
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
  const usageFormat = useAppStoreKey('statusBarUsageFormat')
  const disabledTuiAgents = useAppStoreKey('settings', (s) => s?.disabledTuiAgents)
  const { shownHostId } = useUsageMachine(false)
  const target = useMemo(() => agentDetectionTargetForHost(shownHostId ?? undefined), [shownHostId])
  const { detectedIds, detectionFailed, needsServerUpdate } = useDetectedAgents(target, 'enabled')
  const enabledDetected = useMemo(
    () =>
      detectedIds === null
        ? null
        : new Set(listedAgentIds({ detected: detectedIds, disabled: disabledTuiAgents })),
    [detectedIds, disabledTuiAgents]
  )
  const allToggles = getStatusBarToggles()
  const listedProviders = enabledDetected
    ? allToggles.filter(
        (toggle): toggle is UsageStatusBarToggleEntry =>
          isUsageStatusBarProvider(toggle.id) &&
          USAGE_STATUS_BAR_PROVIDER_AGENTS[toggle.id].some((agent) => enabledDetected.has(agent))
      )
    : []
  const otherToggles = allToggles.filter((toggle) => !isUsageStatusBarProvider(toggle.id))
  // A timed-out local probe also reports an empty list.
  const noAgentsDetected =
    detectedIds === null ? detectionFailed || needsServerUpdate : detectedIds.length === 0
  const isDetecting = detectedIds === null && !noAgentsDetected
  const hasProvidersBlock = isDetecting || noAgentsDetected || listedProviders.length > 0
  const percentageEntry = getUsagePercentageDisplayEntry()
  const usageFormatEntry = getStatusBarUsageFormatEntry()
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
      listedProviders.some((toggle) => matchesSettingsSearch(searchQuery, toggle)))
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
              listedProviders={listedProviders}
              statusBarItems={statusBarItems}
            />
          ) : null}

          {hasProvidersBlock && (noQuery || sectionMatches || providerMatches) ? (
            <AppearanceStatusBarProviders
              title={providersTitle}
              providers={listedProviders}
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
