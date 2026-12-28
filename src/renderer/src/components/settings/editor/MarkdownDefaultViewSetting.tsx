import { GENERAL_SETTING_ANCHORS } from '../general/general-setting-anchors'
import { getGeneralEditorSettingKeywords } from './general-editor-search'
import type React from 'react'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import {
  normalizeMarkdownDefaultViewMode,
  type MarkdownDefaultViewMode
} from '../../../../../shared/editor/markdown/markdown-default-view-mode'
import { useTranslate } from '@/i18n/use-translate'
import { Label } from '../../ui/label'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { SettingsSegmentedControl } from '../form-controls/SettingsFormControls'
import { appStoreActions } from '@/store/actions'

type MarkdownDefaultViewSettingProps = {
  settings: Pick<GlobalSettings, 'markdownDefaultViewMode'>
}

export function MarkdownDefaultViewSetting({
  settings
}: MarkdownDefaultViewSettingProps): React.JSX.Element {
  const t = useTranslate()
  // Why: the store action keeps already-open Markdown tabs on the view they show.
  const setMarkdownDefaultViewMode = appStoreActions.setMarkdownDefaultViewMode
  const title = t(
    'auto.components.settings.GeneralEditorSettingsSection.1dd79964bf',
    'Default Markdown view'
  )
  const description = t(
    'auto.components.settings.GeneralEditorSettingsSection.markdownDefaultViewDesc',
    'Right-click a Markdown tab’s view switcher to change its opening view.'
  )

  return (
    <SearchableSetting
      id={GENERAL_SETTING_ANCHORS.markdownView}
      title={title}
      description={description}
      keywords={getGeneralEditorSettingKeywords(GENERAL_SETTING_ANCHORS.markdownView)}
      className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3"
    >
      <div className="min-w-0 grow basis-44 space-y-0.5">
        <Label>{title}</Label>
        <p className="text-xs text-muted-foreground">{description}</p>
      </div>
      <SettingsSegmentedControl<MarkdownDefaultViewMode>
        ariaLabel={title}
        value={normalizeMarkdownDefaultViewMode(settings.markdownDefaultViewMode)}
        onChange={(mode) => setMarkdownDefaultViewMode(mode)}
        options={[
          {
            value: 'source',
            label: t('auto.components.editor.EditorViewToggle.4d6ccb7ba6', 'Source')
          },
          {
            value: 'rich',
            label: t('auto.components.editor.EditorViewToggle.bcaccaddf1', 'Rich editor')
          },
          {
            value: 'preview',
            label: t('auto.components.editor.EditorViewToggle.0d193dc03c', 'Preview')
          }
        ]}
      />
    </SearchableSetting>
  )
}
