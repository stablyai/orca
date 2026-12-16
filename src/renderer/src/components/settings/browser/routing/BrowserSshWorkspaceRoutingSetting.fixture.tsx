import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { getDefaultSettings } from '../../../../../../shared/orca-profiles/constants'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { appStoreActions } from '@/store/actions'
import { SettingsGroup } from '../../section-layout/SettingsGroup'
import { BrowserSshWorkspaceRoutingSetting } from './BrowserSshWorkspaceRoutingSetting'

function SshWorkspaceRoutingFixture(): React.JSX.Element | null {
  const settings = useAppStoreKey('settings')
  if (!settings) {
    return null
  }
  return (
    <div className="settings-view-shell bg-background p-8 text-foreground">
      <SettingsGroup>
        <BrowserSshWorkspaceRoutingSetting
          settings={settings}
          updateSettings={appStoreActions.updateSettings}
        />
      </SettingsGroup>
    </div>
  )
}

export const sshHost = defineFixture({
  width: 720,
  render: () => <SshWorkspaceRoutingFixture />
})

export const thisDevice = defineFixture({
  ...sshHost,
  store: {
    settings: {
      ...getDefaultSettings('/fixture'),
      browserSshWorkspaceRoutingEnabled: false
    }
  }
})

export const perHostOptOut = defineFixture({
  ...sshHost,
  store: {
    settings: {
      ...getDefaultSettings('/fixture'),
      browserSshWorkspaceRoutingEnabled: true,
      browserSshWorkspaceRoutingDisabledTargetIds: ['ssh-devbox']
    },
    sshTargetLabels: new Map([['ssh-devbox', 'devbox']])
  }
})
