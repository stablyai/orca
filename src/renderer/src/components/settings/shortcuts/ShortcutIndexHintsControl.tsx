import React from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { appStoreActions } from '@/store/actions'
import { useTranslate } from '@/i18n/use-translate'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import { getAlwaysShowIndexShortcutHintsSearchEntry } from './shortcuts-search'

export function ShortcutIndexHintsControl(): React.JSX.Element {
  const t = useTranslate()
  const checked = useAppStoreKey(
    'settings',
    (settings) => settings?.alwaysShowIndexShortcutHints === true
  )
  const entry = getAlwaysShowIndexShortcutHintsSearchEntry()
  return (
    <SearchableSetting
      id="always-show-index-shortcut-hints"
      title={entry.title}
      description={entry.description}
      keywords={entry.keywords}
      className="max-w-none"
    >
      <SettingsSwitchRow
        label={t(
          'auto.components.settings.ShortcutsPane.alwaysShowIndexShortcutHints.label',
          'Always show workspace and tab shortcuts'
        )}
        description={t(
          'auto.components.settings.ShortcutsPane.alwaysShowIndexShortcutHints.description',
          'Label the first nine workspaces and tabs with the shortcut that selects them. Off: labels appear while you hold the modifier keys.'
        )}
        setting="alwaysShowIndexShortcutHints"
        checked={checked}
        onChange={(next) =>
          void appStoreActions.updateSettings({ alwaysShowIndexShortcutHints: next })
        }
      />
    </SearchableSetting>
  )
}
