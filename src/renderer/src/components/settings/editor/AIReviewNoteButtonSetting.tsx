import type React from 'react'
import { GENERAL_SETTING_ANCHORS } from '../general/general-setting-anchors'
import { getGeneralEditorSettingKeywords } from './general-editor-search'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import { useTranslate } from '@/i18n/use-translate'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'

type AIReviewNoteButtonSettingProps = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
}

export function AIReviewNoteButtonSetting({
  settings,
  updateSettings
}: AIReviewNoteButtonSettingProps): React.JSX.Element {
  const t = useTranslate()
  return (
    <SearchableSetting
      id={GENERAL_SETTING_ANCHORS.reviewNoteButton}
      title={t('settings.editor.reviewNoteButton.title', 'AI review note button')}
      description={t(
        'settings.editor.reviewNoteButton.description',
        'Show the plus button for adding review notes in files and diffs. The Add Review Note shortcut still works when the button is hidden.'
      )}
      keywords={getGeneralEditorSettingKeywords(GENERAL_SETTING_ANCHORS.reviewNoteButton)}
    >
      <SettingsSwitchRow
        label={t('settings.editor.reviewNoteButton.title', 'AI review note button')}
        description={t(
          'settings.editor.reviewNoteButton.description',
          'Show the plus button for adding review notes in files and diffs. The Add Review Note shortcut still works when the button is hidden.'
        )}
        checked={settings.editorReviewNoteButtonEnabled !== false}
        onChange={() =>
          updateSettings({
            editorReviewNoteButtonEnabled: settings.editorReviewNoteButtonEnabled === false
          })
        }
      />
    </SearchableSetting>
  )
}
