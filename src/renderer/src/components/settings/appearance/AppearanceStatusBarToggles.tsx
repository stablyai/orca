import type React from 'react'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import { getProviderDisplayName } from '#shared/agent-usage/display/usage-provider-windows'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import type { StatusBarItem } from '../../../../../shared/ui-chrome/ui-chrome-types'
import type { FeatureInteractionId } from '../../../../../shared/feature-education/interactions/feature-interaction-catalog'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { getStatusBarUsageWindowPreference } from '#shared/status-bar/status-bar-usage-window-preference'
import { Checkbox } from '../../ui/checkbox'
import { ProviderIcon } from '../../status-bar/usage/provider-usage-labels'
import { useOwnerUsageRateLimits } from '../../status-bar/usage/use-owner-usage-rate-limits'
import { useUsageMachine } from '../../status-bar/usage/use-usage-host-options'
import { buildUsageWindowOptions } from '../../status-bar/usage/usage-window-option-labels'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import type { StatusBarToggleEntry } from './status-bar-toggle-entry'
import { StatusBarWindowSelect, getStatusBarItemProviderLimits } from './StatusBarWindowSelect'

export type UsageStatusBarProvider = ProviderRateLimits['provider']
export type UsageStatusBarToggleEntry = StatusBarToggleEntry & { id: UsageStatusBarProvider }

// Exhaustive map so a new usage provider cannot be forgotten.
export const USAGE_STATUS_BAR_PROVIDER_AGENTS: Record<UsageStatusBarProvider, readonly TuiAgent[]> =
  {
    claude: ['claude'],
    codex: ['codex'],
    gemini: ['gemini'],
    antigravity: ['antigravity'],
    'opencode-go': ['opencode', 'opencode2'],
    kimi: ['kimi'],
    minimax: ['minimax-code'],
    grok: ['grok'],
    cursor: ['cursor'],
    copilot: ['copilot'],
    zcode: ['zcode'],
    muse: ['muse'],
    deepseek: ['dsh'],
    'mistral-vibe': ['mistral-vibe']
  }

export const isUsageStatusBarProvider = (id: StatusBarItem): id is UsageStatusBarProvider =>
  Object.hasOwn(USAGE_STATUS_BAR_PROVIDER_AGENTS, id)

function recordStatusBarToggleInteraction(
  id: StatusBarItem,
  recordFeatureInteraction: (feature: FeatureInteractionId) => void
): void {
  if (id === 'resource-usage') {
    recordFeatureInteraction('resource-manager')
  } else if (id === 'ports') {
    recordFeatureInteraction('ports')
  } else if (id === 'ssh') {
    recordFeatureInteraction('ssh')
  } else if (isUsageStatusBarProvider(id)) {
    recordFeatureInteraction('usage-tracking')
  }
}

const GRID_CLASS =
  'grid grid-cols-[repeat(auto-fill,minmax(124px,1fr))] gap-x-2 @max-[240px]:grid-cols-[repeat(auto-fill,minmax(104px,1fr))]'

export function AppearanceStatusBarProviders(props: {
  title: string
  providers: readonly UsageStatusBarToggleEntry[]
  statusBarItems: readonly StatusBarItem[]
  isDetecting: boolean
  noAgentsDetected: boolean
  toggleStatusBarItem: (id: StatusBarItem) => void
  recordFeatureInteraction: (feature: FeatureInteractionId) => void
}): React.JSX.Element {
  const t = useTranslate()
  const { isDetecting, noAgentsDetected, providers, statusBarItems } = props
  return (
    <div className="py-[9px] @container" aria-busy={isDetecting || undefined}>
      <div className="mb-1.5 text-sm leading-[1.4] font-medium">{props.title}</div>
      {isDetecting ? (
        <div aria-hidden="true" className={`${GRID_CLASS} h-6 grid-rows-1 overflow-hidden`}>
          {[64, 52, 72].map((width) => (
            <div key={width} className="flex h-6 items-center gap-2">
              <span className="size-4 shrink-0 rounded-[4px] bg-muted" />
              <span className="h-3 rounded bg-muted" style={{ width }} />
            </div>
          ))}
        </div>
      ) : noAgentsDetected ? (
        <div className="flex min-h-6 items-center text-settings-detail text-muted-foreground">
          {t(
            'auto.components.settings.AgentsPane.noAgentsDetected',
            'No agents detected. If one is installed, the probe may have timed out.'
          )}
        </div>
      ) : (
        <div className={GRID_CLASS}>
          {providers.map((toggle) => (
            <label
              key={toggle.id}
              data-settings-search-title={toggle.title}
              className="flex h-6 min-w-0 scroll-mt-6 cursor-pointer items-center gap-2 whitespace-nowrap text-settings-detail text-foreground"
            >
              <Checkbox
                checked={statusBarItems.includes(toggle.id)}
                onCheckedChange={() => {
                  recordStatusBarToggleInteraction(toggle.id, props.recordFeatureInteraction)
                  props.toggleStatusBarItem(toggle.id)
                }}
                strongEdge
              />
              <span
                aria-hidden="true"
                className="-mr-0.5 flex shrink-0 items-center @max-[240px]:hidden"
              >
                <ProviderIcon provider={toggle.id} size={14} />
              </span>
              <span className="truncate">{getProviderDisplayName(toggle.id)}</span>
            </label>
          ))}
        </div>
      )}
    </div>
  )
}

export function AppearanceStatusBarToggles({
  toggles,
  statusBarItems,
  toggleStatusBarItem,
  recordFeatureInteraction
}: {
  toggles: readonly StatusBarToggleEntry[]
  statusBarItems: readonly StatusBarItem[]
  toggleStatusBarItem: (id: StatusBarItem) => void
  recordFeatureInteraction: (feature: FeatureInteractionId) => void
}): React.JSX.Element {
  return (
    <>
      {toggles.map((toggle) => {
        const onToggle = (): void => {
          recordStatusBarToggleInteraction(toggle.id, recordFeatureInteraction)
          toggleStatusBarItem(toggle.id)
        }
        return (
          <SearchableSetting
            key={toggle.id}
            title={toggle.title}
            description={toggle.description}
            keywords={toggle.keywords}
          >
            <SettingsSwitchRow
              label={toggle.title}
              description={toggle.toggleDescription}
              checked={statusBarItems.includes(toggle.id)}
              onChange={onToggle}
              ariaLabel={toggle.title}
            />
          </SearchableSetting>
        )
      })}
    </>
  )
}

export function AppearanceStatusBarWindowSelects({
  providers
}: {
  providers: readonly UsageStatusBarToggleEntry[]
}): React.JSX.Element | null {
  const t = useTranslate()
  const overrides = useAppStoreKey('statusBarUsageWindowOverrides')
  const localRateLimits = useAppStoreKey('rateLimits')
  const usageMachine = useUsageMachine()
  const { rateLimits } = useOwnerUsageRateLimits(localRateLimits, usageMachine.pickedHostId)
  const selectable = providers.filter((toggle) => {
    const limits = getStatusBarItemProviderLimits(rateLimits, toggle.id)
    const current = getStatusBarUsageWindowPreference(overrides, toggle.id)
    return buildUsageWindowOptions(limits, t, current).length > 1
  })
  if (selectable.length === 0) {
    return null
  }
  return (
    <>
      {selectable.map((toggle) => (
        <StatusBarWindowSelect
          key={toggle.id}
          item={toggle.id}
          limits={getStatusBarItemProviderLimits(rateLimits, toggle.id)}
        />
      ))}
    </>
  )
}
