import { defineFixture } from '../../../component-fixtures/component-fixture'
import { useAppStore } from '@/store/index'
import { ChatSettingsSection } from './ChatSettingsSection'
import { ActiveSettingsSectionProvider } from '../section-layout/SettingsSection'
import { LOCAL_SETTINGS_HOST_SCOPE } from '../host-scope/settings-host-scope'

function ChatSettingsPreview(): React.JSX.Element | null {
  const settings = useAppStore((state) => state.settings)
  const updateSettings = useAppStore((state) => state.updateSettings)
  return settings ? (
    <ActiveSettingsSectionProvider value="chat">
      <ChatSettingsSection
        settings={settings}
        updateSettings={updateSettings}
        writeSourceControlAiSettings={async () => {}}
        searchEntries={[]}
        showDesktopOnlySettings
        hostScope={LOCAL_SETTINGS_HOST_SCOPE}
        isMounted
      />
    </ActiveSettingsSectionProvider>
  ) : null
}

export const desktop = defineFixture({ width: 820, render: () => <ChatSettingsPreview /> })
export const narrow = defineFixture({ width: 390, render: () => <ChatSettingsPreview /> })

// The real page density: Settings shell rows are 44px minimum, which sets the five-row caps.
function InSettingsShell(): React.JSX.Element {
  return (
    <div className="settings-view-shell bg-background text-foreground">
      <div className="p-6">
        <ChatSettingsPreview />
      </div>
    </div>
  )
}

export const shell = defineFixture({ width: 820, render: () => <InSettingsShell /> })
export const shellNarrow = defineFixture({ width: 390, render: () => <InSettingsShell /> })
export const shellScrolledToBottom = defineFixture({
  width: 820,
  render: () => <InSettingsShell />,
  interact: (frame) => {
    for (const scroller of frame.querySelectorAll<HTMLElement>(
      '[data-settings-scroll-rows] > div'
    )) {
      scroller.scrollTop = scroller.scrollHeight
    }
  }
})
