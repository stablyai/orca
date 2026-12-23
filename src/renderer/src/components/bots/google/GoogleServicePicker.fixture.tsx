import { defineFixture } from '../../../component-fixtures/component-fixture'
import { GoogleServicePicker } from './GoogleServicePicker'

export const settingsConnectPanel = defineFixture({
  width: 520,
  render: () => (
    <div className="space-y-3 bg-background p-4">
      <p className="text-sm font-medium">Your team’s Google app is added</p>
      <GoogleServicePicker value={['gmail']} onChange={() => {}} ringClassName="ring-background" />
    </div>
  )
})
