import { defineFixture } from '../../component-fixtures/component-fixture'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import { defaultHeavyCommandPolicy } from '../../../../shared/host-workloads/heavy-command-policy'
import { HeavyCommandPolicyForm } from './HeavyCommandPolicyForm'

export const settings = defineFixture({
  width: 448,
  store: { settings: { ...getDefaultSettings('/home/fixture'), uiLanguage: 'en' } },
  render: () => (
    <HeavyCommandPolicyForm
      value={defaultHeavyCommandPolicy(16 * 1024 ** 3)}
      busy={false}
      disabled={false}
      onSave={async () => true}
    />
  )
})
