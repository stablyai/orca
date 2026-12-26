import { defineFixture } from '../../../component-fixtures/component-fixture'
import { stubBots } from '../../../component-fixtures/fixture-bots'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { ConfirmationDialogProvider } from '../../dismiss/confirmation/confirmation-dialog'
import { LOCAL_SETTINGS_HOST_SCOPE } from '@/runtime/hosts/selection/settings-host-scope'
import { SettingsSection } from '../section-layout/SettingsSection'
import { BotsSettingsPane } from './BotsSettingsPane'

function Pane(): React.JSX.Element | null {
  const settings = useAppStoreKey('settings')
  if (!settings) {
    return null
  }
  const updateSettings = (updates: Partial<GlobalSettings>): void => {
    useAppStore.setState({ settings: { ...settings, ...updates } })
  }
  return (
    <div className="settings-view-shell px-4">
      <SettingsSection
        id="bots"
        title="Bots"
        description="Your AI teammate with a name, memory and automations."
        forceVisible
      >
        <BotsSettingsPane
          settings={settings}
          updateSettings={updateSettings}
          updateCleanupSettings={updateSettings}
          cleanupHostScope={LOCAL_SETTINGS_HOST_SCOPE}
        />
      </SettingsSection>
    </div>
  )
}

const results = {
  'pairedServerAsks.servers': { servers: [] },
  'workspaceCleanup.preview': { evaluatedAt: 0, rows: [] }
}

const pane = {
  width: 784,
  store: { settings: getDefaultSettings('/Users/test') },
  setup: () => stubBots([], undefined, { results }),
  render: () => (
    <ConfirmationDialogProvider>
      <Pane />
    </ConfirmationDialogProvider>
  )
}

export const expanded = defineFixture(pane)

export const withNewHomeChat = defineFixture({
  ...pane,
  store: { settings: { ...pane.store.settings, botsEnabled: true, showNewHomeChatEntry: true } }
})

export const withWorkspaceCleanup = defineFixture({
  ...pane,
  interact: (frame) => {
    for (const group of frame.querySelectorAll<HTMLButtonElement>(
      '[data-slot="collapsible-trigger"][aria-expanded="true"]'
    )) {
      group.click()
    }
  }
})

export const linkedAccounts = defineFixture({
  ...pane,
  width: 400,
  setup: () =>
    stubBots([], undefined, {
      results: {
        ...results,
        'bots.linear.state': {
          ok: true,
          value: {
            workspaces: [
              { workspaceId: 'acme', name: 'Acme', userName: 'Dana', defaultBotId: null }
            ]
          }
        },
        'bots.github.state': {
          ok: true,
          value: {
            accounts: [{ userId: '42', login: 'dana', installations: [], defaultBotId: null }],
            installations: []
          }
        },
        'google.status': { client: null, accounts: [], defaultAccount: null, bots: [] }
      }
    })
})
