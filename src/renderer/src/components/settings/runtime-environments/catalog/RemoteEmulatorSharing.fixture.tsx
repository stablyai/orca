import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { RemoteEmulatorSharing } from './RemoteEmulatorSharing'

export const devices = defineFixture({
  width: 560,
  store: {
    runtimeEnvironments: [
      {
        id: 'build-host',
        name: 'Build host',
        createdAt: 1,
        updatedAt: 1,
        lastUsedAt: null,
        runtimeId: null,
        endpoints: [
          {
            id: 'fixture-ws',
            kind: 'websocket',
            label: 'Build host',
            endpoint: 'ws://192.0.2.1:6768'
          }
        ],
        preferredEndpointId: 'fixture-ws'
      }
    ]
  },
  setup: () => {
    window.api.emulator.deviceShare = async () => null
    window.api.mobile.listRuntimeAccessGrants = async () => ({ grants: [] })
    window.api.runtime.call = async ({ method }) => ({
      id: 'fixture',
      ok: true,
      _meta: { runtimeId: 'local' },
      result:
        method === 'emulator.listDevices'
          ? [
              {
                name: 'Pixel Tablet',
                id: 'tablet',
                backend: 'android',
                state: 'booted',
                isAvailable: true
              },
              {
                name: 'iPad simulator',
                id: 'ipad',
                backend: 'ios',
                state: 'shutdown',
                isAvailable: true
              }
            ]
          : []
    })
  },
  render: () => (
    <RemoteEmulatorSharing
      target={{ kind: 'local' }}
      hostName={null}
      projects={['example.test/demo/mobile', 'example.test/demo/kiosk']}
      settings={{
        androidProjectDevices: {
          tablet: { mode: 'projects', projects: ['example.test/demo/mobile'] },
          ipad: { mode: 'hidden' }
        }
      }}
      setAudience={async () => {}}
      updateSettings={async () => {}}
    />
  )
})
