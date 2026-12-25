import { GENERAL_SETTING_ANCHORS } from '../general/general-setting-anchors'
import { getGeneralEditorSettingKeywords } from './general-editor-search'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { useTranslate } from '@/i18n/use-translate'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { Label } from '../../ui/label'
import { SettingsSegmentedControl } from '../form-controls/SettingsFormControls'

type DiffDefaultViewSettingProps = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
}

export function DiffDefaultViewSetting({
  settings,
  updateSettings
}: DiffDefaultViewSettingProps): React.JSX.Element {
  const t = useTranslate()
  return (
    <SearchableSetting
      id={GENERAL_SETTING_ANCHORS.diffView}
      title={t(
        'auto.components.settings.GeneralEditorSettingsSection.b11d620d45',
        'Default diff view'
      )}
      description={t(
        'auto.components.settings.GeneralEditorSettingsSection.b492397d34',
        'Preferred presentation format for showing git diffs by default.'
      )}
      keywords={getGeneralEditorSettingKeywords(GENERAL_SETTING_ANCHORS.diffView)}
      className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3"
    >
      <div className="min-w-0 grow basis-44 space-y-0.5">
        <Label>
          {t(
            'auto.components.settings.GeneralEditorSettingsSection.b11d620d45',
            'Default diff view'
          )}
        </Label>
        <p className="text-xs text-muted-foreground">
          {t(
            'auto.components.settings.GeneralEditorSettingsSection.b492397d34',
            'Preferred presentation format for showing git diffs by default.'
          )}
        </p>
      </div>
      <SettingsSegmentedControl
        ariaLabel={t(
          'auto.components.settings.GeneralEditorSettingsSection.b11d620d45',
          'Default diff view'
        )}
        value={settings.diffDefaultView}
        onChange={(option) => updateSettings({ diffDefaultView: option })}
        options={[
          {
            value: 'inline',
            label: t('auto.components.settings.GeneralEditorSettingsSection.05b6df93b3', 'Inline')
          },
          {
            value: 'side-by-side',
            label: t(
              'auto.components.settings.GeneralEditorSettingsSection.12cbc0d0d6',
              'Side-by-side'
            )
          }
        ]}
      />
    </SearchableSetting>
  )
}
