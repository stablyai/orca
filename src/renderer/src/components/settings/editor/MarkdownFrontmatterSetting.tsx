import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import { GENERAL_SETTING_ANCHORS } from '../general/general-setting-anchors'
import { searchKeywords } from '../search/settings-search-keywords'
import { SearchableSetting } from '../section-layout/SearchableSetting'

export function getMarkdownFrontmatterSearchEntry(t: Translate = translate) {
  return {
    title: t('settings.markdownFrontmatter.title', 'Show Markdown front matter'),
    description: t(
      'settings.markdownFrontmatter.description',
      'Show YAML and TOML metadata by default in the rich editor and preview.'
    ),
    keywords: searchKeywords(
      [
        ['settings.general.search.keywords.markdown', 'markdown'],
        [
          'auto.components.editor.EditorContent.e4b074749d',
          'Front Matter',
          { aliases: ['frontmatter', 'yaml', 'toml'] }
        ]
      ],
      t
    )
  }
}

export function MarkdownFrontmatterSetting({
  settings,
  updateSettings
}: {
  settings: Pick<GlobalSettings, 'markdownFrontmatterVisibleByDefault'>
  updateSettings: (updates: Partial<GlobalSettings>) => void
}): React.JSX.Element {
  const t = useTranslate()
  const entry = getMarkdownFrontmatterSearchEntry(t)
  return (
    <SearchableSetting id={GENERAL_SETTING_ANCHORS.markdownFrontmatter} {...entry}>
      <SettingsSwitchRow
        label={entry.title}
        description={entry.description}
        checked={settings.markdownFrontmatterVisibleByDefault !== false}
        onChange={(checked) => updateSettings({ markdownFrontmatterVisibleByDefault: checked })}
      />
    </SearchableSetting>
  )
}
