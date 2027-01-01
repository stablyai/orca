import { useAppStoreKey } from '@/store/use-app-store-keys'
import { appStoreActions } from '@/store/actions'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import { defineFixture } from '@/component-fixtures/component-fixture'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { EditorKeybindingsSetting } from './EditorKeybindingsSetting'

function LiveSetting(): React.JSX.Element | null {
  const settings = useAppStoreKey('settings')
  return settings ? (
    <div className="settings-view-shell p-4">
      <SettingsGroup title="Editor">
        <EditorKeybindingsSetting
          settings={settings}
          updateSettings={appStoreActions.updateSettings}
        />
      </SettingsGroup>
    </div>
  ) : null
}

export const standard = defineFixture({ width: 760, render: () => <LiveSetting /> })

export const vim = defineFixture({
  width: 760,
  render: () => <LiveSetting />,
  store: {
    settings: {
      ...getDefaultSettings('/home/fixture'),
      editorKeybindings: 'vim',
      editorVimRelativeLineNumbers: true
    }
  }
})
