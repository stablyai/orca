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

/** A cloud bot's Slack app whose creator's grant no longer serves the team. */
export const slackGrantNeeded = defineFixture({
  width: 560,
  render: () => (
    <div className="p-4">
      <CloudBotNeedsYouList
        items={NEEDS_YOU.filter((item) => item.kind === 'slack_grant_needed')}
        handlers={handlers}
        botNames={new Map([[BOT, 'Payments bot']])}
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

/** G-43: an admin handed back the caller's takeover; the item names them from the team roster. */
export const takeoverHandedBack = defineFixture({
  width: 560,
  render: () => (
    <div className="p-4">
      <CloudBotNeedsYouList
        items={[
          {
            kind: 'takeover_ended',
            botId: BOT,
            runId: 'cbr_0123456789abcdef01234567',
            taskKey: 'fix-tests',
            title: 'A teammate handed fix-tests back to the bot, ending your takeover.',
            createdAt: FIXTURE_NOW - 120_000,
            byUserId: 'u_carol',
            keptWork: true,
            actions: []
          }
        ]}
        handlers={handlers}
        botNames={new Map([[BOT, 'Payments bot']])}
        memberNames={new Map([['u_carol', 'Carol Diaz']])}
        now={FIXTURE_NOW}
      />
    </div>
  )
})
