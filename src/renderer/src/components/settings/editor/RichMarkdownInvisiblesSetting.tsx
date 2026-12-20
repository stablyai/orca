import { GENERAL_SETTING_ANCHORS } from '../general/general-setting-anchors'
import { getGeneralEditorSettingKeywords } from './general-editor-search'
import type React from 'react'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { useTranslate } from '@/i18n/use-translate'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { SettingsSwitchRow } from '../form-controls/SettingsFormControls'

type RichMarkdownInvisiblesSettingProps = {
  settings: Pick<GlobalSettings, 'richMarkdownShowInvisibles'>
  updateSettings: (updates: Partial<GlobalSettings>) => void
}

export function RichMarkdownInvisiblesSetting({
  settings,
  updateSettings
}: RichMarkdownInvisiblesSettingProps): React.JSX.Element {
  const t = useTranslate()
  const enabled = settings.richMarkdownShowInvisibles ?? false
  const title = t('settings.editor.invisibles.title', 'Rich Markdown invisible characters')
  const description = t(
    'settings.editor.invisibles.description',
    'Mark line breaks, non-breaking spaces, tabs and zero-width characters in the rich editor.'
  )

  return (
    <SearchableSetting
      id={GENERAL_SETTING_ANCHORS.invisibles}
      title={title}
      description={description}
      keywords={getGeneralEditorSettingKeywords(GENERAL_SETTING_ANCHORS.invisibles)}
    >
      <SettingsSwitchRow
        label={title}
        description={description}
        checked={enabled}
        onChange={() => updateSettings({ richMarkdownShowInvisibles: !enabled })}
      />
    </SearchableSetting>
  )
}
