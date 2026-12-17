import { defineFixture } from '../../../../component-fixtures/component-fixture'
import type { AccountsPaneSectionModel } from '../accounts-pane-types'
import { renderAccountsLocationSection } from './accounts-pane-location-section'

function locationModel(runtime: 'host' | 'wsl'): AccountsPaneSectionModel {
  // SAFETY: fixture only drives renderAccountsLocationSection's location-control fields.
  return {
    accountRuntime: {
      runtime,
      label: 'Windows',
      wslDistro: runtime === 'wsl' ? 'Ubuntu' : null
    },
    updateSettingsOrThrow: async () => {},
    wslAvailable: true,
    wslCapabilitiesLoading: false,
    wslDistros: ['Ubuntu'],
    wslSupportedPlatform: true
  } as unknown as AccountsPaneSectionModel
}

export const windowsHost = defineFixture({
  width: 720,
  setup() {
    Object.defineProperty(window.navigator, 'userAgent', {
      configurable: true,
      get: () => 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)'
    })
  },
  render: () => renderAccountsLocationSection(locationModel('host'))
})
