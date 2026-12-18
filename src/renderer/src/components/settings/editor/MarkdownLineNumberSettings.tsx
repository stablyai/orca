import type React from 'react'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { useTranslate } from '@/i18n/use-translate'
import { GENERAL_SETTING_ANCHORS } from '../general/general-setting-anchors'
import { getGeneralEditorSettingKeywords } from './general-editor-search'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { SettingsSwitchRow } from '../form-controls/SettingsFormControls'

type MarkdownLineNumberSettingsProps = {
  settings: Pick<GlobalSettings, 'markdownSourceLineNumbers' | 'markdownCodeBlockLineNumbers'>
  updateSettings: (updates: Partial<GlobalSettings>) => void
}

export function MarkdownLineNumberSettings({
  settings,
  updateSettings
}: MarkdownLineNumberSettingsProps): React.JSX.Element {
  const t = useTranslate()
  const sourceLineNumbers = settings.markdownSourceLineNumbers === true
  const codeBlockLineNumbers = settings.markdownCodeBlockLineNumbers === true
  const sourceTitle = t('settings.general.markdownSourceLineNumbers.title', 'Source line numbers')
  const sourceDescription = t(
    'settings.general.markdownSourceLineNumbers.description',
    'Show the source file line of each block in Markdown preview and the rich editor.'
  )
  const codeTitle = t(
    'settings.general.markdownCodeBlockLineNumbers.title',
    'Code block line numbers'
  )
  const codeDescription = t(
    'settings.general.markdownCodeBlockLineNumbers.description',
    'Number the lines of code blocks in Markdown preview and the rich editor.'
  )

  return (
    <>
      <SearchableSetting
        id={GENERAL_SETTING_ANCHORS.markdownSourceLineNumbers}
        title={sourceTitle}
        description={sourceDescription}
        keywords={getGeneralEditorSettingKeywords(
          GENERAL_SETTING_ANCHORS.markdownSourceLineNumbers
        )}
      >
        <SettingsSwitchRow
          label={sourceTitle}
          description={sourceDescription}
          checked={sourceLineNumbers}
          onChange={() => updateSettings({ markdownSourceLineNumbers: !sourceLineNumbers })}
        />
      </SearchableSetting>
      <SearchableSetting
        id={GENERAL_SETTING_ANCHORS.markdownCodeBlockLineNumbers}
        title={codeTitle}
        description={codeDescription}
        keywords={getGeneralEditorSettingKeywords(
          GENERAL_SETTING_ANCHORS.markdownCodeBlockLineNumbers
        )}
      >
        <SettingsSwitchRow
          label={codeTitle}
          description={codeDescription}
          checked={codeBlockLineNumbers}
          onChange={() => updateSettings({ markdownCodeBlockLineNumbers: !codeBlockLineNumbers })}
        />
      </SearchableSetting>
    </>
  )
}
