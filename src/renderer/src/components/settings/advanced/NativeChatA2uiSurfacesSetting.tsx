import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { useTranslate } from '@/i18n/use-translate'
import { SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { getExperimentalSearchEntry } from './experimental-search'

type Props = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>
}

export function NativeChatA2uiSurfacesSetting({
  settings,
  updateSettings
}: Props): React.JSX.Element {
  const t = useTranslate()
  const entry = getExperimentalSearchEntry().a2uiSurfaces
  const enabled = settings.nativeChatA2uiSurfaces === true
  return (
    <SearchableSetting {...entry} id="experimental-a2ui-surfaces" className="max-w-none">
      <SettingsSwitchRow
        label={entry.title}
        description={entry.description}
        checked={enabled}
        ariaLabel={t(
          'components.settings.nativeChat.a2uiSurfacesToggleLabel',
          'Toggle A2UI surfaces'
        )}
        onChange={() => updateSettings({ nativeChatA2uiSurfaces: !enabled })}
      />
    </SearchableSetting>
  )
}
