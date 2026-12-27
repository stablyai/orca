import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { useTranslate } from '@/i18n/use-translate'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { NativeChatHostSwitchSetting } from '../chat/NativeChatHostSwitchSetting'
import type { SettingsHostScope } from '@/runtime/hosts/selection/settings-host-scope'
import { getExperimentalSearchEntry } from './experimental-search'

type Props = {
  settings: GlobalSettings
  /** The host picked in Settings; the host's launch gate delivers the skill, so it stores the switch. */
  hostScope: SettingsHostScope
}

export function NativeChatA2uiSurfacesSetting({ settings, hostScope }: Props): React.JSX.Element {
  const t = useTranslate()
  const entry = getExperimentalSearchEntry().a2uiSurfaces
  return (
    <SearchableSetting {...entry} id="experimental-a2ui-surfaces" className="max-w-none">
      <NativeChatHostSwitchSetting
        settings={settings}
        hostScope={hostScope}
        settingKey="nativeChatA2uiSurfaces"
        label={entry.title}
        description={entry.description}
        ariaLabel={t(
          'components.settings.nativeChat.a2uiSurfacesToggleLabel',
          'Toggle A2UI surfaces'
        )}
      />
    </SearchableSetting>
  )
}
