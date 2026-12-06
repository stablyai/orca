import { GENERAL_SETTING_ANCHORS } from '../general/general-setting-anchors'
import type React from 'react'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import {
  normalizeHtmlDefaultViewMode,
  type HtmlDefaultViewMode
} from '../../../../../shared/editor/html/html-default-view-mode'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import { Label } from '../../ui/label'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { SettingsSegmentedControl } from '../form-controls/SettingsFormControls'

type HtmlDefaultViewSettingProps = {
  settings: Pick<GlobalSettings, 'htmlDefaultViewMode'>
}

export function HtmlDefaultViewSetting({
  settings
}: HtmlDefaultViewSettingProps): React.JSX.Element {
  const t = useTranslate()
  const updateSettings = useAppStore((s) => s.updateSettings)
  const title = t('settings.general.htmlDefaultViewTitle', 'Default HTML view')
  const description = t(
    'settings.general.htmlDefaultViewDesc',
    'How HTML files open from the File Explorer. Preview shows the rendered page in the Orca Browser.'
  )

  return (
    <SearchableSetting
      id={GENERAL_SETTING_ANCHORS.htmlView}
      title={title}
      description={description}
      keywords={['html', 'default', 'view', 'source', 'preview', 'browser', 'render']}
      className="flex items-center justify-between gap-4 py-3"
    >
      <div className="min-w-0 flex-1 space-y-0.5">
        <Label>{title}</Label>
        <p className="text-xs text-muted-foreground">{description}</p>
      </div>
      <SettingsSegmentedControl<HtmlDefaultViewMode>
        ariaLabel={title}
        value={normalizeHtmlDefaultViewMode(settings.htmlDefaultViewMode)}
        onChange={(mode) => void updateSettings({ htmlDefaultViewMode: mode })}
        options={[
          {
            value: 'source',
            label: t('auto.components.editor.EditorViewToggle.4d6ccb7ba6', 'Source')
          },
          {
            value: 'preview',
            label: t('settings.general.htmlDefaultViewPreview', 'Preview')
          }
        ]}
      />
    </SearchableSetting>
  )
}
