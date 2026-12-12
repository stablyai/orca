import { defineFixture } from '../../../component-fixtures/component-fixture'
import { stubBots } from '../../../component-fixtures/fixture-bots'
import { useAppStore } from '@/store'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { ConfirmationDialogProvider } from '../../dismiss/confirmation/confirmation-dialog'
import { Button } from '../../ui/button'
import Settings from '../Settings'
import { rememberSettingsVisit } from './settings-visit-memory'

const settings = getDefaultSettings('/fixture')

function SettingsVisit(): React.JSX.Element {
  const activeView = useAppStore((state) => state.activeView)
  const openSettings = useAppStore((state) => state.openSettingsPage)
  return (
    <div className="flex h-[640px] bg-background">
      <ConfirmationDialogProvider>
        {activeView === 'settings' ? (
          <Settings />
        ) : (
          <div className="flex h-full items-center justify-center">
            <Button onClick={openSettings}>Open Settings</Button>
          </div>
        )}
      </ConfirmationDialogProvider>
    </div>
  )
}

export const settingsVisit = defineFixture({
  width: 1100,
  store: {
    settings,
    activeView: 'settings',
    previousViewBeforeSettings: 'terminal',
    settingsNavigationTarget: null,
    settingsSearchQuery: '',
    repos: []
  },
  setup: () => {
    rememberSettingsVisit(null)
    stubBots([])
    window.api = {
      ...window.api,
      settings: { ...window.api.settings, get: async () => settings },
      speech: { ...window.api.speech, getModelStates: async () => [] },
      appIcon: {
        importCustom: async () => null,
        readCustomPreview: async () => null,
        removeCustom: async () => {}
      }
    }
  },
  render: () => <SettingsVisit />
})
