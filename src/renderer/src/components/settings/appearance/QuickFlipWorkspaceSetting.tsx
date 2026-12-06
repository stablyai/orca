import type React from 'react'

import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import { getQuickFlipOnActiveClickEntry } from './appearance-sidebar-search'
import { useTranslate } from '@/i18n/use-translate'

type QuickFlipWorkspaceSettingProps = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
}

/** Quick flip: clicking the active workspace card switches back to the previously active one. */
export function QuickFlipWorkspaceSetting({
  settings,
  updateSettings
}: QuickFlipWorkspaceSettingProps): React.JSX.Element {
  const t = useTranslate()
  const entry = getQuickFlipOnActiveClickEntry()
  return (
    <SearchableSetting
      title={entry.title}
      description={entry.description}
      keywords={entry.keywords}
    >
      <SettingsSwitchRow
        label={t('auto.components.settings.AppearancePane.quickFlip.title', 'Quick flip')}
        description={t(
          'auto.components.settings.AppearancePane.quickFlip.description',
          'Clicking the active workspace switches back to the previous one; click again to flip back.'
        )}
        checked={settings.quickFlipWorkspaceOnActiveClick === true}
        onChange={() =>
          updateSettings({
            quickFlipWorkspaceOnActiveClick: !(settings.quickFlipWorkspaceOnActiveClick === true)
          })
        }
      />
    </SearchableSetting>
  )
}
