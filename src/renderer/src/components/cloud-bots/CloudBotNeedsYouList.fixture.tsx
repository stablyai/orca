import { defineFixture } from '../../component-fixtures/component-fixture'
import { CloudBotNeedsYouList, type CloudBotNeedsYouHandlers } from './CloudBotNeedsYouList'
import { FIXTURE_NOW, NEEDS_YOU } from './cloud-bots-api-fixtures'
import { BOT } from '../../../../shared/cloud-bots/cloud-bots-wire-fixture-samples'

const handlers: CloudBotNeedsYouHandlers = {
  answer: async () => true,
  review: () => {},
  act: () => {},
  openRun: () => {}
}

/** Questions, approvals and fixes, each in its own group. */
export const needsYou = defineFixture({
  width: 560,
  render: () => (
    <div className="p-4">
      <CloudBotNeedsYouList
        items={NEEDS_YOU}
        handlers={handlers}
        botNames={new Map([[BOT, 'Payments bot']])}
        now={FIXTURE_NOW}
      />
    </div>
  )
})

export const empty = defineFixture({
  width: 560,
  render: () => (
    <div className="p-4">
      <CloudBotNeedsYouList items={[]} handlers={handlers} />
    </div>
  )
})
