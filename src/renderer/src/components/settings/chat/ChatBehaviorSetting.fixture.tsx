import { defineFixture } from '../../../component-fixtures/component-fixture'
import { useAppStore } from '../../../store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { LOCAL_SETTINGS_HOST_SCOPE } from '../host-scope/settings-host-scope'
import { ChatBehaviorSetting } from './ChatBehaviorSetting'

function BehaviorSettings(): React.JSX.Element {
  const settings = useAppStoreKey('settings')!
  return (
    <div className="settings-view-shell bg-background p-8 text-foreground">
      <ChatBehaviorSetting
        settings={settings}
        updateSettings={(updates) =>
          useAppStore.setState({ settings: { ...settings, ...updates } })
        }
        hostScope={LOCAL_SETTINGS_HOST_SCOPE}
        forceVisible
      />
    </div>
  )
}

export const enterSends = defineFixture({
  width: 760,
  setup: () =>
    useAppStore.setState(({ settings }) => ({
      settings: { ...settings!, nativeChatPermissionMode: undefined }
    })),
  render: () => <BehaviorSettings />
})

export const enterInsertsNewline = defineFixture({
  ...enterSends,
  interact: (frame) => {
    frame.querySelector<HTMLButtonElement>('#chat-enter-to-send [role="switch"]')!.click()
  }
})

export const narrow = defineFixture({ ...enterInsertsNewline, width: 390 })
