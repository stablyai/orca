import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { useTranslate } from '@/i18n/use-translate'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import type { SettingsHostScope } from '../host-scope/settings-host-scope'
import { NativeChatHostSwitchSetting } from './NativeChatHostSwitchSetting'
import type { getChatBehaviorEntriesByKey } from './chat-behavior-search'

export function ChatGentleSteerSetting({
  entry,
  settings,
  hostScope,
  forceVisible
}: {
  entry: ReturnType<typeof getChatBehaviorEntriesByKey>['gentleSteer']
  settings: GlobalSettings
  hostScope: SettingsHostScope
  forceVisible: boolean
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <SearchableSetting
      {...entry}
      id={entry.targetSectionId}
      forceVisible={forceVisible}
      className="max-w-none"
    >
      <NativeChatHostSwitchSetting
        settings={settings}
        hostScope={hostScope}
        settingKey="nativeChatGentleSteer"
        label={entry.title}
        description={entry.description}
        ariaLabel={t(
          'components.settings.nativeChat.gentleSteerToggleLabel',
          'Toggle letting Claude finish its current step'
        )}
      />
    </SearchableSetting>
  )
}
