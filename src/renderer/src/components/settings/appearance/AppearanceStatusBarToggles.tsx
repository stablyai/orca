import type React from 'react'
import type { StatusBarItem } from '../../../../../shared/ui-chrome/ui-chrome-types'
import type { FeatureInteractionId } from '../../../../../shared/feature-education/interactions/feature-interaction-catalog'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { SettingsRow, SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import { Switch } from '../../ui/switch'
import { useId } from 'react'
import { isStatusBarUsageWindowProvider } from '../../../../../shared/status-bar/status-bar-usage-window-preference'
import { StatusBarWindowSelect } from './StatusBarWindowSelect'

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
    id === 'mistral-vibe'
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
            {isStatusBarUsageWindowProvider(toggle.id) ? (
              <UsageStatusBarToggleRow
                title={toggle.title}
                description={toggle.toggleDescription}
                checked={statusBarItems.includes(toggle.id)}
                onToggle={onToggle}
                item={toggle.id}
              />
            ) : (
              <SettingsSwitchRow
                label={toggle.title}
                description={toggle.toggleDescription}
                checked={statusBarItems.includes(toggle.id)}
                onChange={onToggle}
                ariaLabel={toggle.title}
              />
            )}
          </SearchableSetting>
        )
      })}
    </>
  )
}

function UsageStatusBarToggleRow({
  item,
  title,
  description,
  checked,
  onToggle
}: {
  item: StatusBarItem
  title: string
  description: string
  checked: boolean
  onToggle: () => void
}): React.JSX.Element {
  const switchId = useId()
  const descriptionId = description ? `${switchId}-description` : undefined
  return (
    <SettingsRow
      label={title}
      htmlFor={switchId}
      description={description}
      descriptionId={descriptionId}
      control={
        <div className="flex items-center gap-2">
          <StatusBarWindowSelect item={item} />
          <Switch
            id={switchId}
            checked={checked}
            onCheckedChange={onToggle}
            aria-label={title}
            aria-describedby={descriptionId}
          />
        </div>
      }
    />
  )
}
