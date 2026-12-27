import { defineFixture } from '../../../component-fixtures/component-fixture'
import { GoogleServicePicker } from './GoogleServicePicker'

export const settingsConnectPanel = defineFixture({
  width: 520,
  render: () => (
    <div className="space-y-3 bg-background p-4">
      <p className="text-sm font-medium">Your team’s Google app is added</p>
      <GoogleServicePicker
        target={{ kind: 'local' }}
        value={['gmail']}
        onChange={() => {}}
        ringClassName="ring-background"
      />
    </div>
  )
})

export const readOnly = defineFixture({
  width: 396,
  render: () => (
    <div className="bg-background p-4">
      <GoogleServicePicker
        target={{ kind: 'local' }}
        value={['gmail-readonly', 'calendar']}
        onChange={() => {}}
      />
    </div>
  )
})

export const olderServer = defineFixture({
  width: 396,
  render: () => (
    <div className="bg-background p-4">
      <GoogleServicePicker
        target={{ kind: 'environment', environmentId: 'fixture-older-server' }}
        value={['gmail']}
        onChange={() => {}}
      />
    </div>
  )
})
