import { defineFixture } from '../../../component-fixtures/component-fixture'
import { setCloudBotsAccessForFixtures } from '../../cloud-bots/use-cloud-bots-access'
import { BotWorkersRunOnRow } from './BotWorkersRunOnRow'
import { SettingsInsetGroup } from './BotSettingsRows'

const row = (hostId: 'local' | `runtime:${string}`, computer: string) => (
  <div className="p-4">
    <SettingsInsetGroup>
      <BotWorkersRunOnRow bot={{ hostId }} computer={computer} />
    </SettingsInsetGroup>
  </div>
)

/** The team has Orca Cloud bots: a task can ask for Orca Cloud. */
export const cloudOn = defineFixture({
  width: 360,
  setup: () => setCloudBotsAccessForFixtures('create'),
  render: () => row('local', 'Local Mac')
})

export const cloudOff = defineFixture({
  width: 360,
  setup: () => setCloudBotsAccessForFixtures('off'),
  render: () => row('local', 'Local Mac')
})

/** A paired computer says for itself whether it can hand work to Orca Cloud. */
export const pairedComputer = defineFixture({
  width: 360,
  setup: () => setCloudBotsAccessForFixtures('create'),
  render: () => row('runtime:studio', 'Studio')
})
