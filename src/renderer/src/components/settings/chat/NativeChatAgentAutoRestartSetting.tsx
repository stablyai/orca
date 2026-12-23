import type React from 'react'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { useTranslate } from '@/i18n/use-translate'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import type { getNativeChatAgentAutoRestartSearchEntry } from './native-chat-agent-auto-restart-search-entry'

type NativeChatAgentAutoRestartSettingProps = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
  entry: ReturnType<typeof getNativeChatAgentAutoRestartSearchEntry>
  forceVisible: boolean
}

export function NativeChatAgentAutoRestartSetting({
  settings,
  updateSettings,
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
      <SettingsSwitchRow
        label={entry.title}
        description={entry.description}
        checked={settings.nativeChatAgentAutoRestart !== false}
        ariaLabel={t(
          'components.settings.nativeChat.agentAutoRestartToggle',
          'Toggle automatic restart of chat agents'
        )}
        onChange={() =>
          updateSettings({
            nativeChatAgentAutoRestart: settings.nativeChatAgentAutoRestart === false
          })
        }
      />
    </SearchableSetting>
  )
}
