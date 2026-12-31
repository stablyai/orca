import { defineFixture } from '@/component-fixtures/component-fixture'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { PickedSettingsHostProvider } from '../../host-scope/setting-scope-label'
import { SettingsGroup } from '../../section-layout/SettingsGroup'
import { TerminalWindowsAdministratorSection } from '../../terminal/platform/TerminalWindowsAdministratorSection'
import { TerminalWindowsShellSection } from '../../terminal/platform/TerminalWindowsShellSection'
import { DefaultWindowsProjectRuntimeSetting } from './DefaultWindowsProjectRuntimeSetting'

function Demo({ host }: { host: string | null }): React.JSX.Element {
  const settings = useAppStoreKey('settings')!
  return (
    <PickedSettingsHostProvider value={host}>
      <div className="settings-view-shell space-y-6 p-4">
        <SettingsGroup title="Workspaces">
          <DefaultWindowsProjectRuntimeSetting
            settings={settings}
            updateSettings={() => {}}
            wslSupportedPlatform
            wslAvailable
            wslDistros={['Ubuntu']}
            wslCapabilitiesLoading={false}
          />
        </SettingsGroup>
        <SettingsGroup title="Windows">
          <TerminalWindowsAdministratorSection />
        </SettingsGroup>
        <TerminalWindowsShellSection
          settings={settings}
          allowCustomShell
          updateSettings={() => {}}
          windowsShell="powershell.exe"
          usesPwsh={false}
          gitBashAvailable
          wslAvailable
          offersWsl={false}
          hasLocalWslDistro
        />
      </div>
    </PickedSettingsHostProvider>
  )
}

export const thisComputer = defineFixture({ width: 720, render: () => <Demo host={null} /> })

export const otherHost = defineFixture({
  width: 720,
  render: () => <Demo host="Ubuntu (WSL)" />
})

export const otherHostNarrow = defineFixture({
  width: 380,
  render: () => <Demo host="Ubuntu (WSL)" />
})
