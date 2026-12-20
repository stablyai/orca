import { defineFixture } from '../../../component-fixtures/component-fixture'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { appStoreActions } from '@/store/actions'
import { LOCAL_SETTINGS_HOST_SCOPE } from '../host-scope/settings-host-scope'
import { ChatBehaviorSetting } from './ChatBehaviorSetting'

function ChatSendShortcutSettingsCard(): React.JSX.Element | null {
  const settings = useAppStoreKey('settings')
  return settings ? (
    <div className="settings-view-shell bg-background p-6 text-foreground">
      <ChatBehaviorSetting
        settings={settings}
        updateSettings={appStoreActions.updateSettings}
        hostScope={LOCAL_SETTINGS_HOST_SCOPE}
        forceVisible
      />
    </div>
  ) : null
}

export const enterDefault = defineFixture({
  width: 720,
  render: () => <ChatSendShortcutSettingsCard />
})

export const modEnter = defineFixture({
  width: 720,
  setup: () => {
    void appStoreActions.updateSettings({ nativeChatSendShortcut: 'mod-enter' })
  },
  render: () => <ChatSendShortcutSettingsCard />
})

export const modEnterNarrow = defineFixture({
  width: 390,
  setup: () => {
    void appStoreActions.updateSettings({ nativeChatSendShortcut: 'mod-enter' })
  },
  render: () => <ChatSendShortcutSettingsCard />
})
