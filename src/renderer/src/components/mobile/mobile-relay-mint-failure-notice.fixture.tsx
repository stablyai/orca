import { defineFixture } from '@/component-fixtures/component-fixture'
import { MobileRelayMintFailureNotice } from './mobile-relay-mint-failure-notice'
import { MobilePane } from '../settings/mobile/MobilePane'

const noop = (): void => {}

export const signedOutNotice = defineFixture({
  width: 560,
  store: {
    orcaProfileAuthStatus: {
      activeProfileId: 'default',
      configured: true,
      state: 'reconnect-required',
      persistence: 'none'
    }
  },
  render: () => (
    <div className="p-4">
      <MobileRelayMintFailureNotice
        failure={{
          code: 'relay_signed_out',
          stage: 'create_pairing_relay',
          message: 'Relay pairing invite request failed'
        }}
        onUseLan={noop}
        onRetry={noop}
        onCopyDiagnostics={async () => true}
      />
    </div>
  )
})

export const settingsSignedOutSelectRelay = defineFixture({
  width: 640,
  store: {
    orcaProfileAuthStatus: {
      activeProfileId: 'default',
      configured: true,
      state: 'local',
      persistence: 'none'
    }
  },
  setup: () => {
    window.api.mobile.listNetworkInterfaces = async () => ({
      interfaces: [{ name: 'wlan0', address: '192.168.1.42', family: 'IPv4', kind: 'lan' }]
    })
    window.api.mobile.listDevices = async () => ({ devices: [] })
    window.api.mobile.getRelayStatus = async () => ({ status: 'offline' })
    window.api.orcaProfiles.authStatus = async () => ({
      activeProfileId: 'default',
      configured: true,
      state: 'local',
      persistence: 'none'
    })
  },
  interact: async (frame) => {
    const relayOption = frame.querySelector<HTMLElement>('[role="radio"]')
    relayOption?.click()
    await new Promise((resolve) => setTimeout(resolve, 100))
  },
  render: () => (
    <div className="settings-view-shell p-6">
      <MobilePane />
    </div>
  )
})
