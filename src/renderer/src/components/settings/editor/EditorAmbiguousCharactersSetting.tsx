import { GENERAL_SETTING_ANCHORS } from '../general/general-setting-anchors'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { useTranslate } from '@/i18n/use-translate'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { SettingsSwitchRow } from '../form-controls/SettingsFormControls'

type EditorAmbiguousCharactersSettingProps = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
}

export function EditorAmbiguousCharactersSetting({
  settings,
  updateSettings
}: EditorAmbiguousCharactersSettingProps): React.JSX.Element {
  const t = useTranslate()
  const title = t('settings.general.ambiguousCharactersTitle', 'Highlight ambiguous characters')
  const description = t(
    'settings.general.ambiguousCharactersDescription',
    'Box letters that look like common ASCII ones, such as the Turkish dotless i. Markdown is never boxed.'
  )
  const enabled = settings.editorHighlightAmbiguousCharacters !== false
  return (
    <SearchableSetting
      id={GENERAL_SETTING_ANCHORS.ambiguousCharacters}
      title={title}
      description={description}
      keywords={['unicode', 'ambiguous', 'confusable', 'highlight']}
    >
      <SettingsSwitchRow
        label={title}
        description={description}
        checked={enabled}
        onChange={() => updateSettings({ editorHighlightAmbiguousCharacters: !enabled })}
      />
    </SearchableSetting>
  )
}
