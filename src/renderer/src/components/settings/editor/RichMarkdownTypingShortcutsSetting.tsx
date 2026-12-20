import { GENERAL_SETTING_ANCHORS } from '../general/general-setting-anchors'
import { getGeneralEditorSettingKeywords } from './general-editor-search'
import type React from 'react'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { useTranslate } from '@/i18n/use-translate'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { SettingsSwitchRow } from '../form-controls/SettingsFormControls'

type RichMarkdownTypingShortcutsSettingProps = {
  settings: Pick<GlobalSettings, 'richMarkdownTypingShortcutsEnabled'>
  updateSettings: (updates: Partial<GlobalSettings>) => void
}

export function RichMarkdownTypingShortcutsSetting({
  settings,
  updateSettings
}: RichMarkdownTypingShortcutsSettingProps): React.JSX.Element {
  const t = useTranslate()
  const enabled = settings.richMarkdownTypingShortcutsEnabled ?? true
  const title = t(
    'settings.general.editor.richMarkdownTypingShortcuts.title',
    'Rich Markdown typing shortcuts'
  )
  const description = t(
    'settings.general.editor.richMarkdownTypingShortcuts.description',
    'Turn typed Markdown such as **bold**, # and - into formatting, and web addresses into links, in the rich editor.'
  )

  return (
    <SearchableSetting
      id={GENERAL_SETTING_ANCHORS.typingShortcuts}
      title={title}
      description={description}
      keywords={getGeneralEditorSettingKeywords(GENERAL_SETTING_ANCHORS.typingShortcuts)}
    >
      <SettingsSwitchRow
        label={title}
        description={description}
        checked={enabled}
        onChange={() => updateSettings({ richMarkdownTypingShortcutsEnabled: !enabled })}
      />
    </SearchableSetting>
  )
}
