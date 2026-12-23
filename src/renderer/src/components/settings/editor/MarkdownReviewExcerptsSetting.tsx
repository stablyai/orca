import { GENERAL_SETTING_ANCHORS } from '../general/general-setting-anchors'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { includeMarkdownReviewExcerpts } from '@/lib/editor/markdown/review-notes/markdown-review-notes-setting'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { SettingsSwitchRow } from '../form-controls/SettingsFormControls'

export function getReviewExcerptSearchEntry(t: Translate = translate) {
  return {
    title: t('settings.editor.markdownReviewExcerpts', 'Include excerpts in Markdown review notes'),
    description: t(
      'settings.editor.markdownReviewExcerptsDescription',
      'Include a short quote from the file when you copy notes or send them to an agent.'
    )
  }
}

export function MarkdownReviewExcerptsSetting({
  settings,
  updateSettings
}: {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
}): React.JSX.Element {
  const entry = getReviewExcerptSearchEntry(useTranslate())
  const enabled = includeMarkdownReviewExcerpts(settings)
  return (
    <SearchableSetting id={GENERAL_SETTING_ANCHORS.reviewExcerpts} {...entry}>
      <SettingsSwitchRow
        label={entry.title}
        description={entry.description}
        checked={enabled}
        onChange={() => updateSettings({ markdownReviewExcerptsEnabled: !enabled })}
      />
    </SearchableSetting>
  )
}
