import type React from 'react'
import type { StatusBarItem } from '../../../../../shared/ui-chrome/ui-chrome-types'
import type { FeatureInteractionId } from '../../../../../shared/feature-education/interactions/feature-interaction-catalog'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { SettingsRow, SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'
import { useTranslate } from '@/i18n/use-translate'
import {
  isStatusBarUsageProvider,
  type StatusBarUsageDisplay,
  type StatusBarUsageProvider
} from '../../../../../shared/status-bar/status-bar-usage-display'

type StatusBarToggleEntry = {
  id: StatusBarItem
  title: string
  description: string
  keywords: string[]
  toggleDescription: string
}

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
  } else if (isStatusBarUsageProvider(id)) {
    recordFeatureInteraction('usage-tracking')
  }
}

export function AppearanceStatusBarToggles({
  toggles,
  statusBarItems,
  toggleStatusBarItem,
  statusBarMenuOnlyUsage,
  setStatusBarUsageDisplay,
  recordFeatureInteraction
}: {
  toggles: readonly StatusBarToggleEntry[]
  statusBarItems: readonly StatusBarItem[]
  toggleStatusBarItem: (id: StatusBarItem) => void
  statusBarMenuOnlyUsage: readonly StatusBarUsageProvider[]
  setStatusBarUsageDisplay: (id: StatusBarUsageProvider, display: StatusBarUsageDisplay) => void
  recordFeatureInteraction: (feature: FeatureInteractionId) => void
}): React.JSX.Element {
  const t = useTranslate()
  const displayOptions = [
    {
      value: 'bar-and-menu',
      label: t('settings.appearance.statusBar.usageDisplayBarAndMenu', 'Status bar and menu')
    },
    {
      value: 'menu-only',
      label: t('settings.appearance.statusBar.usageDisplayMenuOnly', 'Menu only')
    },
    {
      value: 'hidden',
      label: t('settings.appearance.statusBar.usageDisplayHidden', 'Hidden')
    }
  ] as const

  return (
    <>
      {toggles.map(({ id, title, description, keywords, toggleDescription }) => {
        const enabled = statusBarItems.includes(id)
        return (
          <SearchableSetting key={id} title={title} description={description} keywords={keywords}>
            {isStatusBarUsageProvider(id) ? (
              <SettingsRow
                label={title}
                description={toggleDescription}
                control={
                  <Select
                    value={
                      enabled
                        ? statusBarMenuOnlyUsage.includes(id)
                          ? 'menu-only'
                          : 'bar-and-menu'
                        : 'hidden'
                    }
                    onValueChange={(value) => {
                      const option = displayOptions.find((entry) => entry.value === value)
                      if (option) {
                        recordStatusBarToggleInteraction(id, recordFeatureInteraction)
                        setStatusBarUsageDisplay(id, option.value)
                      }
                    }}
                  >
                    <SelectTrigger size="sm" className="min-w-[160px]" aria-label={title}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {displayOptions.map((option) => (
                        <SelectItem key={option.value} value={option.value}>
                          {option.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                }
              />
            ) : (
              <SettingsSwitchRow
                label={title}
                description={toggleDescription}
                checked={enabled}
                onChange={() => {
                  recordStatusBarToggleInteraction(id, recordFeatureInteraction)
                  toggleStatusBarItem(id)
                }}
                ariaLabel={title}
              />
            )}
          </SearchableSetting>
        )
      })}
    </>
  )
}
