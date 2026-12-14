import { defineFixture } from '../../../component-fixtures/component-fixture'
import { useAppStore } from '../../../store'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { AccountSwitchRunningSetting } from './account-switch-running-setting'
import { appStoreActions } from '@/store/actions'

// The row as Settings → Accounts shows it, under automatic switching.
function RunningSwitchFixture(): React.JSX.Element | null {
  const settings = useAppStore((state) => state.settings)
  return settings ? (
    <div className="settings-view-shell bg-background p-8 text-foreground">
      <SettingsGroup>
        <AccountSwitchRunningSetting
          owner={{ kind: 'local' }}
          settings={settings}
          updateSettings={appStoreActions.updateSettings}
        />
      </SettingsGroup>
    </div>
  ) : null
}

export const setting = defineFixture({ width: 720, render: () => <RunningSwitchFixture /> })

export const settingOpen = defineFixture({
  ...setting,
  interact: (frame) => frame.querySelector<HTMLElement>('[role="combobox"]')?.click()
})

export const settingNarrow = defineFixture({ ...setting, width: 360 })
