import React, { Fragment, useState } from 'react'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import type { StatusBarItem } from '../../../../../shared/ui-chrome/ui-chrome-types'
import type { FeatureInteractionId } from '../../../../../shared/feature-education/interactions/feature-interaction-catalog'
import { useTranslate } from '@/i18n/use-translate'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import { StatusBarMemorySetting } from './StatusBarMemorySetting'
import {
  AntigravityUsageDisclaimerDialog,
  disableAntigravityUsageMeter,
  enableAntigravityUsageMeter
} from '../../status-bar/usage/AntigravityUsageDisclaimerDialog'
import {
  getAntigravityStatusBarToggleAction,
  isAntigravityStatusBarToggleChecked
} from '../../status-bar/composition/status-bar-provider-visibility'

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
  } else if (
    id === 'claude' ||
    id === 'codex' ||
    id === 'antigravity' ||
    id === 'opencode-go' ||
    id === 'kimi' ||
    id === 'minimax' ||
    id === 'grok' ||
    id === 'cursor' ||
    id === 'muse'
  ) {
    recordFeatureInteraction('usage-tracking')
  }
}

export function AppearanceStatusBarToggles({
  toggles,
  settings,
  statusBarItems,
  toggleStatusBarItem,
  recordFeatureInteraction,
  updateSettings
}: {
  toggles: readonly StatusBarToggleEntry[]
  settings: GlobalSettings
  statusBarItems: readonly StatusBarItem[]
  toggleStatusBarItem: (id: StatusBarItem) => void
  recordFeatureInteraction: (feature: FeatureInteractionId) => void
  updateSettings: (updates: Partial<GlobalSettings>) => void
}): React.JSX.Element {
  const t = useTranslate()
  const [antigravityDisclaimerOpen, setAntigravityDisclaimerOpen] = useState(false)

  return (
    <>
      {toggles.map((toggle) => {
        const isAntigravity = toggle.id === 'antigravity'
        const antigravityToggleState = {
          remoteOwned: false,
          antigravityUsageEnabled: settings.antigravityUsageEnabled === true,
          itemVisible: statusBarItems.includes(toggle.id)
        }
        const enabled = isAntigravity
          ? isAntigravityStatusBarToggleChecked(antigravityToggleState)
          : statusBarItems.includes(toggle.id)
        return (
          <Fragment key={toggle.id}>
            <SearchableSetting
              title={toggle.title}
              description={toggle.description}
              keywords={toggle.keywords}
            >
              <SettingsSwitchRow
                label={toggle.title}
                description={toggle.toggleDescription}
                checked={enabled}
                onChange={() => {
                  if (isAntigravity) {
                    const action = getAntigravityStatusBarToggleAction(antigravityToggleState)
                    if (action === 'request-enable') {
                      setAntigravityDisclaimerOpen(true)
                      return
                    }
                    if (action === 'disable-and-hide') {
                      disableAntigravityUsageMeter(t)
                      toggleStatusBarItem(toggle.id)
                      return
                    }
                  }
                  recordStatusBarToggleInteraction(toggle.id, recordFeatureInteraction)
                  toggleStatusBarItem(toggle.id)
                }}
                ariaLabel={toggle.title}
              />
            </SearchableSetting>
            {toggle.id === 'resource-usage' && enabled ? (
              <StatusBarMemorySetting settings={settings} updateSettings={updateSettings} />
            ) : null}
          </Fragment>
        )
      })}
      <AntigravityUsageDisclaimerDialog
        open={antigravityDisclaimerOpen}
        onOpenChange={setAntigravityDisclaimerOpen}
        onConfirm={() => enableAntigravityUsageMeter(t)}
      />
    </>
  )
}
