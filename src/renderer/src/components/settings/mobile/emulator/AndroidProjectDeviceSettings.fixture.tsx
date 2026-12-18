import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { AndroidProjectDeviceSettings } from './AndroidProjectDeviceSettings'

export const remote = defineFixture({
  width: 420,
  render: () => (
    <AndroidProjectDeviceSettings
      devices={[{ name: 'Pixel Tablet', udid: 'tablet', backend: 'android' }]}
      target={{ kind: 'environment', environmentId: 'test-host' }}
      projectsOnHost={['example.test/demo/mobile', 'example.test/demo/kiosk']}
      settings={{
        androidProjectDevices: {
          tablet: { mode: 'projects', projects: ['example.test/demo/mobile'] }
        }
      }}
      setAudience={async () => {}}
    />
  )
})
