import type React from 'react'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { useTranslate } from '@/i18n/use-translate'
import { GENERAL_SETTING_ANCHORS } from './general-setting-anchors'
import { getGeneralPairedSplitLayoutSearchEntry } from './general-search'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { SettingsSwitchRow } from '../form-controls/SettingsFormControls'

type PairedSplitLayoutSettingProps = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
}

export function PairedSplitLayoutSetting({
  settings,
  updateSettings
}: PairedSplitLayoutSettingProps): React.JSX.Element {
  const t = useTranslate()
  const title = t(
    'settings.general.pairedSplitLayout.title',
    'Keep split layout separate on this computer'
  )
  const description = t(
    'settings.general.pairedSplitLayout.description',
    'Keep tab-group splits, sizes, and tab placement local to this computer for workspaces on paired servers. Opening or closing a tab still syncs everywhere.'
  )
  const enabled = settings.keepPairedSplitLayoutSeparate === true
  return (
    <SearchableSetting
      id={GENERAL_SETTING_ANCHORS.pairedSplitLayout}
      title={title}
      description={description}
      keywords={getGeneralPairedSplitLayoutSearchEntry().keywords}
    >
      <SettingsSwitchRow
        label={title}
        description={description}
        checked={enabled}
        onChange={() => updateSettings({ keepPairedSplitLayoutSeparate: !enabled })}
      />
    </SearchableSetting>
  )
}
