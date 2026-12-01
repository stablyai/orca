import { defineFixture } from '../../component-fixtures/component-fixture'
import { CloudBotSettingsPanel } from './CloudBotSettingsPanel'
import { CloudBotOrgSettingsView } from './CloudBotOrgSettings'
import { CloudBotDesignateMenuView } from './CloudBotDesignateMenu'
import { BOT_DETAIL, CHECKS, FIXTURE_ME } from './cloud-bots-api-fixtures'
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

/** The holder's login expired: setup says so and how to fix it. */
export const checksFailed = defineFixture({
  width: 600,
  render: () => panel(BOT_DETAIL, CHECKS.loginFailed)
})

/** Launch: "Ask for approval before opening a PR" is hidden for a bot that has it off. */
export const approvalHidden = defineFixture({
  width: 600,
  render: () =>
    panel(
      {
        ...BOT_DETAIL,
        policy: { ...BOT_DETAIL.policy, publish: { ...BOT_DETAIL.policy.publish, mode: 'auto' } }
      },
      null
    )
})

/** A bot that already has approval_required on keeps the toggle, on, so it can be turned off. */
export const approvalShownWhenOn = defineFixture({
  width: 600,
  render: () =>
    panel(
      {
        ...BOT_DETAIL,
        policy: {
          ...BOT_DETAIL.policy,
          publish: { ...BOT_DETAIL.policy.publish, mode: 'approval_required' }
        }
      },
      null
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

/** The team "Block bot merges" switch, as an admin and as a member sees it. */
export const orgBlockMerges = defineFixture({
  width: 600,
  render: () => (
    <div className="space-y-4 p-4">
      <CloudBotOrgSettingsView blocked admin onChange={() => {}} />
      <CloudBotOrgSettingsView blocked={false} admin={false} onChange={() => {}} />
    </div>
  )
})

/** An admin's Ask a member list, from the team roster. */
export const askMember = defineFixture({
  width: 360,
  render: () => (
    <div className="flex h-[260px] justify-end p-4">
      <CloudBotDesignateMenuView
        members={[
          { userId: 'user_riley', name: 'Riley Reviewer' },
          { userId: 'user_sam', name: 'Sam Lee' }
        ]}
        directory={
          new Map([
            ['user_riley', { name: 'Riley Reviewer', email: null }],
            ['user_sam', { name: 'Sam Lee', email: null }]
          ])
        }
        onPick={() => {}}
      />
    </div>
  ),
  interact: async (frame) => {
    // Radix menus open on pointerdown, not click.
    frame
      .querySelector<HTMLElement>('button')
      ?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
    await new Promise((resolve) => setTimeout(resolve, 300))
  }
})
