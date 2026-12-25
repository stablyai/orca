import { GENERAL_SETTING_ANCHORS } from '../general/general-setting-anchors'
import { getGeneralEditorSettingKeywords } from './general-editor-search'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { useTranslate } from '@/i18n/use-translate'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { Label } from '../../ui/label'
import { SettingsSegmentedControl } from '../form-controls/SettingsFormControls'

type DiffFileTreeSettingProps = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
}

export function DiffFileTreeSetting({
  settings,
  updateSettings
}: DiffFileTreeSettingProps): React.JSX.Element {
  const t = useTranslate()
  return (
    <SearchableSetting
      id={GENERAL_SETTING_ANCHORS.diffTree}
      title={t(
        'auto.components.settings.GeneralEditorSettingsSection.3f63d16992',
        'Default diff file tree'
      )}
      description={t(
        'auto.components.settings.GeneralEditorSettingsSection.1b87897af9',
        'Show or hide the file tree when opening combined diff views.'
      )}
      keywords={getGeneralEditorSettingKeywords(GENERAL_SETTING_ANCHORS.diffTree)}
      className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3"
    >
      <div className="min-w-0 grow basis-44 space-y-0.5">
        <Label>
          {t(
            'auto.components.settings.GeneralEditorSettingsSection.3f63d16992',
            'Default diff file tree'
          )}
        </Label>
        <p className="text-xs text-muted-foreground">
          {t(
            'auto.components.settings.GeneralEditorSettingsSection.1b87897af9',
            'Show or hide the file tree when opening combined diff views.'
          )}
        </p>
      </div>
      <SettingsSegmentedControl
        ariaLabel={t(
          'auto.components.settings.GeneralEditorSettingsSection.3f63d16992',
          'Default diff file tree'
        )}
        value={settings.combinedDiffFileTreeVisibleByDefault ? 'shown' : 'hidden'}
        onChange={(option) =>
          updateSettings({ combinedDiffFileTreeVisibleByDefault: option === 'shown' })
        }
        options={[
          {
            value: 'shown',
            label: t('auto.components.settings.GeneralEditorSettingsSection.73a09aad63', 'Shown')
          },
          {
            value: 'hidden',
            label: t('auto.components.settings.GeneralEditorSettingsSection.5a1ea6eaa2', 'Hidden')
          }
        ]}
      />
    </SearchableSetting>
  )
}
