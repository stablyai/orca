import { defineFixture } from '../../component-fixtures/component-fixture'
import { CloudBotSettingsPanel } from './CloudBotSettingsPanel'
import { BOT_DETAIL, CHECKS, FIXTURE_ME } from './cloud-bots-fixture-data'
import { USER_B } from '../../../../shared/cloud-bots/cloud-bots-wire-fixture-samples'
import type { GetBotResponse } from '../../../../shared/cloud-bots/cloud-bots-wire'

const login = { useMine: () => {}, withdraw: () => {} }

const panel = (
  bot: GetBotResponse,
  checks: Parameters<typeof CloudBotSettingsPanel>[0]['checks'],
  meUserId = FIXTURE_ME
) => (
  <div className="p-4">
    <CloudBotSettingsPanel
      bot={bot}
      meUserId={meUserId}
      checks={checks}
      onRerunChecks={() => {}}
      onSavePublish={async () => true}
      login={login}
    />
  </div>
)

export const checksRunning = defineFixture({
  width: 600,
  render: () => panel(BOT_DETAIL, CHECKS.running)
})

/** "Require a different approver" with no one but the requester able to approve. */
export const noReviewer = defineFixture({
  width: 600,
  render: () =>
    panel(
      {
        ...BOT_DETAIL,
        policy: {
          ...BOT_DETAIL.policy,
          publish: { ...BOT_DETAIL.policy.publish, approverMustDiffer: true }
        },
        review: { independentApprovers: [], state: 'no_reviewer', optout: null }
      },
      CHECKS.noReviewer
    )
})

/** Merge when checks pass can't turn on: the base branch has no required check. */
export const mergePolicyUnmet = defineFixture({
  width: 600,
  render: () => panel(BOT_DETAIL, CHECKS.mergePolicy)
})

/** Seen by a teammate: the login is someone else's. */
export const holderIsTeammate = defineFixture({
  width: 600,
  render: () => panel(BOT_DETAIL, null, USER_B)
})

/** The holder withdrew: the bot is paused until a member opts in. */
export const agentLoginNeeded = defineFixture({
  width: 600,
  render: () =>
    panel(
      {
        ...BOT_DETAIL,
        bot: { ...BOT_DETAIL.bot, state: 'paused', pauseReason: 'agent_login_needed' },
        agentLogin: {
          holder: BOT_DETAIL.agentLogin!.holder && {
            ...BOT_DETAIL.agentLogin!.holder,
            state: 'withdrawn'
          },
          invitation: null
        }
      },
      null,
      USER_B
    )
})

/** Read-only for a member without `configure`. */
export const readOnly = defineFixture({
  width: 600,
  render: () => panel({ ...BOT_DETAIL, me: { capabilities: ['ask', 'inspect'] } }, null, USER_B)
})
