import type React from 'react'
import type { StatusBarItem } from '../../../../../shared/ui-chrome/ui-chrome-types'
import type { FeatureInteractionId } from '../../../../../shared/feature-education/interactions/feature-interaction-catalog'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { SettingsSwitchRow } from '../form-controls/SettingsFormControls'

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
    id === 'gemini' ||
    id === 'antigravity' ||
    id === 'opencode-go' ||
    id === 'kimi' ||
    id === 'minimax' ||
    id === 'grok' ||
    id === 'cursor' ||
    id === 'zcode' ||
    id === 'muse' ||
    id === 'deepseek' ||
    id === 'mistral-vibe' ||
    id === 'fireworks-nexus'
  ) {
    recordFeatureInteraction('usage-tracking')
  }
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
      {toggles.map((toggle) => (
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
            onChange={() => {
              recordStatusBarToggleInteraction(toggle.id, recordFeatureInteraction)
              toggleStatusBarItem(toggle.id)
            }}
            ariaLabel={toggle.title}
          />
        </SearchableSetting>
      ))}
    </>
  )
}
