import { GENERAL_SETTING_ANCHORS } from '../general/general-setting-anchors'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { translateSearchKeyword } from '../search/settings-search-keywords'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { SettingsSwitchRow } from '../form-controls/SettingsFormControls'

export function getFileLinkPlacementSearchEntry(t: Translate = translate) {
  return {
    title: t('settings.editorFileLinkPlacement.title', 'Open file links beside their source'),
    description: t(
      'settings.editorFileLinkPlacement.description',
      'When a file link opens from a terminal or chat that is the only pane, show the file in a new split beside it. Turn off to open it as a tab in the same pane.'
    ),
    keywords: translateSearchKeyword(
      'settings.editorFileLinkPlacement.keywords',
      'file link split pane tab beside open',
      undefined,
      t
    )
  }
}

export function EditorFileLinkPlacementSetting({
  settings,
  updateSettings
}: {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
}): React.JSX.Element {
  const t = useTranslate()
  const entry = getFileLinkPlacementSearchEntry(t)
  const checked = settings.openFileLinksBesideSource !== false
  return (
    <SearchableSetting id={GENERAL_SETTING_ANCHORS.fileLinkPlacement} {...entry}>
      <SettingsSwitchRow
        label={entry.title}
        description={entry.description}
        checked={checked}
        onChange={() => updateSettings({ openFileLinksBesideSource: !checked })}
      />
    </SearchableSetting>
  )
}
