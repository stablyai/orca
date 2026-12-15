import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { BrowserTerminalLinkActionsSetting } from './BrowserTerminalLinkActionsSetting'
import { appStoreActions } from '@/store/actions'

function LinkClicksFixture(): React.JSX.Element | null {
  const settings = useAppStoreKey('settings')
  const updateSettings = appStoreActions.updateSettings
  if (!settings) {
    return null
  }
  return (
    <div className="settings-view-shell bg-background p-8 text-foreground">
      <BrowserTerminalLinkActionsSetting
        settings={settings}
        updateSettings={updateSettings}
        isMac
      />
    </div>
  )
}

export const defaultState = defineFixture({
  width: 720,
  render: () => <LinkClicksFixture />
})
