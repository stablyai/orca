import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { LOCAL_SETTINGS_HOST_SCOPE } from '../host-scope/settings-host-scope'
import { InheritMainCheckoutTrustSetting } from './InheritMainCheckoutTrustSetting'

export const off = defineFixture({
  width: 640,
  render: () => (
    <InheritMainCheckoutTrustSetting
      hostScope={LOCAL_SETTINGS_HOST_SCOPE}
      settings={getDefaultSettings('/home/fixture')}
      updateSettings={() => {}}
    />
  )
})

export const on = defineFixture({
  width: 640,
  render: () => (
    <InheritMainCheckoutTrustSetting
      hostScope={LOCAL_SETTINGS_HOST_SCOPE}
      settings={{
        ...getDefaultSettings('/home/fixture'),
        inheritMainCheckoutTrustOnWorktreeCreate: true
      }}
      updateSettings={() => {}}
    />
  )
})
