import { GENERAL_SETTING_ANCHORS } from '../general/general-setting-anchors'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { translateSearchKeyword } from '../search/settings-search-keywords'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { SettingsSwitchRow } from '../form-controls/SettingsFormControls'

export function getAmbiguousCharactersSearchEntry(t: Translate = translate) {
  return {
    title: t('settings.general.ambiguousCharactersTitle', 'Highlight ambiguous characters'),
    description: t(
      'settings.general.ambiguousCharactersDescription',
      'Box letters that look like common ASCII ones, such as the Turkish dotless i. Markdown is never boxed.'
    ),
    keywords: [
      ...translateSearchKeyword(
        'settings.general.ambiguousCharactersKeywordUnicode',
        'unicode',
        undefined,
        t
      ),
      ...translateSearchKeyword(
        'settings.general.ambiguousCharactersKeywordAmbiguous',
        'ambiguous',
        undefined,
        t
      ),
      ...translateSearchKeyword(
        'settings.general.ambiguousCharactersKeywordConfusable',
        'confusable',
        undefined,
        t
      ),
      ...translateSearchKeyword(
        'settings.general.ambiguousCharactersKeywordHighlight',
        'highlight',
        undefined,
        t
      )
    ]
  }
}

type EditorAmbiguousCharactersSettingProps = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
}

export function EditorAmbiguousCharactersSetting({
  settings,
  updateSettings
}: EditorAmbiguousCharactersSettingProps): React.JSX.Element {
  const t = useTranslate()
  const entry = getAmbiguousCharactersSearchEntry(t)
  const enabled = settings.editorHighlightAmbiguousCharacters !== false
  return (
    <SearchableSetting id={GENERAL_SETTING_ANCHORS.ambiguousCharacters} {...entry}>
      <SettingsSwitchRow
        label={entry.title}
        description={entry.description}
        checked={enabled}
        onChange={() => updateSettings({ editorHighlightAmbiguousCharacters: !enabled })}
      />
    </SearchableSetting>
  )
}
