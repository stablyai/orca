import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { PickedSettingsHostProvider } from '../host-scope/setting-scope-label'
import { PrivacyPane } from './PrivacyPane'

const SETTINGS = {
  ...getDefaultSettings('/tmp'),
  telemetry: { optedIn: false, installId: 'fixture', existedBeforeTelemetryRelease: false }
}

export const thisComputer = defineFixture({
  width: 720,
  render: () => <PrivacyPane settings={SETTINGS} />
})

export const otherHost = defineFixture({
  width: 720,
  render: () => (
    <PickedSettingsHostProvider value="Ubuntu-24.04">
      <PrivacyPane settings={SETTINGS} />
    </PickedSettingsHostProvider>
  )
})

export const otherHostNarrow = defineFixture({
  width: 360,
  render: otherHost.render
})
