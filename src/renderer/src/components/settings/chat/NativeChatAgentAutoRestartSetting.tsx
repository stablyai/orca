import type React from 'react'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { useTranslate } from '@/i18n/use-translate'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import type { SettingsHostScope } from '../host-scope/settings-host-scope'
import { NativeChatHostSwitchSetting } from './NativeChatHostSwitchSetting'
import type { getNativeChatAgentAutoRestartSearchEntry } from './native-chat-agent-auto-restart-search-entry'

type NativeChatAgentAutoRestartSettingProps = {
  settings: GlobalSettings
  /** The host whose watchdog restarts its chat agents. */
  hostScope: SettingsHostScope
  entry: ReturnType<typeof getNativeChatAgentAutoRestartSearchEntry>
  forceVisible: boolean
}

export function NativeChatAgentAutoRestartSetting({
  settings,
  hostScope,
  entry,
  forceVisible
}: NativeChatAgentAutoRestartSettingProps): React.JSX.Element {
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
