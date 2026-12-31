import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { useTranslate } from '@/i18n/use-translate'
import { SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { getWrapWorkspaceTabsSearchEntry } from './general-search'
import { GENERAL_SETTING_ANCHORS } from './general-setting-anchors'

export function WrapWorkspaceTabsSetting({
  settings,
  updateSettings
}: {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
}): React.JSX.Element {
  const t = useTranslate()
  const enabled = settings.wrapWorkspaceTabs === true
  const title = t('settings.general.wrapTabs.title', 'Wrap workspace tabs')
  const description = t(
    'settings.general.wrapTabs.description',
    'Show tabs on up to five rows below an empty title bar instead of scrolling them sideways.'
  )
  return (
    <SearchableSetting
      id={GENERAL_SETTING_ANCHORS.wrapTabs}
      title={title}
      description={description}
      keywords={getWrapWorkspaceTabsSearchEntry().keywords}
    >
      <SettingsSwitchRow
        label={title}
        description={description}
        checked={enabled}
        onChange={() => updateSettings({ wrapWorkspaceTabs: !enabled })}
      />
    </SearchableSetting>
  )
}
