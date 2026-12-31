import { Button } from '@/components/ui/button'
import {
  afterHiddenMcpAppServersWrite,
  nativeChatHiddenMcpAppServers,
  nativeChatOpensMcpApps
} from '@/components/native-chat/mcp-apps/native-chat-mcp-app-visibility'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { SettingsRow, SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import type { SettingsSearchEntry } from '../search/settings-search'

/** Whether tools' apps open in chats, and the servers whose apps were hidden from a chat. */
export function NativeChatMcpAppsSetting({
  entry,
  settings,
  updateSettings
}: {
  entry: SettingsSearchEntry
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>
}): React.JSX.Element {
  const t = useTranslate()
  const shown = nativeChatOpensMcpApps(settings)
  const hiddenServers = nativeChatHiddenMcpAppServers(settings)
  return (
    <>
      <SettingsSwitchRow
        label={entry.title}
        description={entry.description}
        checked={shown}
        ariaLabel={entry.title}
        onChange={() => updateSettings({ nativeChatMcpApps: !shown })}
      />
      {(shown ? hiddenServers : []).map((server) => (
        <SettingsRow
          key={server}
          label={t('components.settings.nativeChat.hiddenMcpApp', '{{server}} apps are hidden', {
            server
          })}
          control={
            <Button
              size="sm"
              variant="outline"
              aria-label={t(
                'components.settings.nativeChat.showMcpAppLabel',
                'Show {{server}} apps',
                { server }
              )}
              onClick={() =>
                afterHiddenMcpAppServersWrite(() =>
                  updateSettings({
                    nativeChatHiddenMcpAppServers: nativeChatHiddenMcpAppServers(
                      useAppStore.getState().settings
                    ).filter((name) => name !== server)
                  })
                )
              }
            >
              {t('components.settings.nativeChat.showMcpApp', 'Show')}
            </Button>
          }
        />
      ))}
    </>
  )
}
