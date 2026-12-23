import { useTranslate } from '@/i18n/use-translate'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import type { SettingsHostScope } from '../host-scope/settings-host-scope'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { NativeChatHostSwitchSetting } from './NativeChatHostSwitchSetting'
import type { getNativeChatAgentAutoRestartSearchEntry } from './native-chat-agent-auto-restart-search-entry'

export function NativeChatAgentAutoRestartSetting({
  entry,
  settings,
  hostScope,
  forceVisible
}: {
  entry: ReturnType<typeof getNativeChatAgentAutoRestartSearchEntry>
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
        settingKey="nativeChatAgentAutoRestart"
        label={entry.title}
        description={entry.description}
        ariaLabel={t(
          'components.settings.nativeChat.agentAutoRestartToggle',
          'Toggle automatic restart of chat agents'
        )}
      />
    </SearchableSetting>
  )
}
