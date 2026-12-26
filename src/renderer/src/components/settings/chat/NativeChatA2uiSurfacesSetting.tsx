import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { useTranslate } from '@/i18n/use-translate'
import { SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { matchesSettingsSearch } from '../search/settings-search'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { getChatA2uiSurfacesSearchEntry } from './chat-a2ui-surfaces-search'

type NativeChatA2uiSurfacesSettingProps = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
  forceVisible?: boolean
}

export function NativeChatA2uiSurfacesSetting({
  settings,
  updateSettings,
  forceVisible = false
}: NativeChatA2uiSurfacesSettingProps): React.JSX.Element | null {
  const t = useTranslate()
  const enabled = settings.nativeChatA2uiSurfaces !== false
  const entry = getChatA2uiSurfacesSearchEntry()
  const query = useAppStoreKey('settingsSearchQuery')
  // Skip the whole group, not just its row, so a filtered-out row leaves no empty slot.
  if (!forceVisible && !matchesSettingsSearch(query, [entry])) {
    return null
  }
  return (
    <SettingsGroup>
      <SearchableSetting
        {...entry}
        id="chat-a2ui-surfaces"
        forceVisible={forceVisible}
        className="max-w-none"
      >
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
    </SettingsGroup>
  )
}
