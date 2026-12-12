import type React from 'react'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import type { LeftSidebarPlacement } from '../../../../../shared/ui-chrome/ui-chrome-types'
import { useTranslate } from '@/i18n/use-translate'
import { SettingsRow, SettingsSegmentedControl } from '../form-controls/SettingsFormControls'

type LeftSidebarPlacementSettingProps = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
}

export function LeftSidebarPlacementSetting({
  settings,
  updateSettings
}: LeftSidebarPlacementSettingProps): React.JSX.Element {
  const t = useTranslate()
  const label = t(
    'auto.components.settings.AppearancePane.leftSidebarPlacement.title',
    'Left sidebar position'
  )
  return (
    <SettingsRow
      label={label}
      description={t(
        'auto.components.settings.AppearancePane.leftSidebarPlacement.description',
        'Dock the workspace and bot list on the left edge or in a strip above the content so chats use the full width.'
      )}
      control={
        <SettingsSegmentedControl<LeftSidebarPlacement>
          size="sm"
          value={settings.leftSidebarPlacement === 'top' ? 'top' : 'left'}
          onChange={(leftSidebarPlacement) => updateSettings({ leftSidebarPlacement })}
          ariaLabel={label}
          options={[
            {
              value: 'left',
              label: t('auto.components.settings.AppearancePane.leftSidebarPlacement.left', 'Left')
            },
            {
              value: 'top',
              label: t('auto.components.settings.AppearancePane.leftSidebarPlacement.top', 'Top')
            }
          ]}
        />
      }
    />
  )
}
