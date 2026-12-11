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
        provider="Claude"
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

const STATUS = { busy: false, enable: () => {}, pause: () => {} }

type BotState = GetBotResponse['bot']['state']
type PauseReason = NonNullable<GetBotResponse['bot']['pauseReason']>

const withState = (state: BotState, pauseReason: PauseReason | null = null): GetBotResponse => ({
  ...BOT_DETAIL,
  bot: { ...BOT_DETAIL.bot, state, pauseReason }
})

const statusPanel = (bot: GetBotResponse, status?: typeof STATUS) => (
  <div className="p-4">
    <CloudBotSettingsPanel
      bot={bot}
      meUserId={FIXTURE_ME}
      checks={null}
      onSavePublish={async () => true}
      login={login}
      status={status}
    />
  </div>
)

/** Just made: not on until its checks pass and a login is set. */
export const statusDraft = defineFixture({
  width: 600,
  render: () => statusPanel(withState('draft'), STATUS)
})

export const statusOn = defineFixture({
  width: 600,
  render: () => statusPanel(withState('enabled'), STATUS)
})

/** Its settings changed what the checks covered: a configure holder turns it on again. */
export const statusPausedSetup = defineFixture({
  width: 600,
  render: () => statusPanel(withState('paused', 'setup_required'), STATUS)
})

/** Orca Cloud stopped taking new bot work for the team. */
export const statusPausedAdmission = defineFixture({
  width: 600,
  render: () => statusPanel(withState('paused', 'admission'), STATUS)
})

/** Paused by a teammate. */
export const statusPausedAdmin = defineFixture({
  width: 600,
  render: () => statusPanel(withState('paused', 'admin'), STATUS)
})

/** A member without configure sees the state and no buttons. */
export const statusMember = defineFixture({
  width: 600,
  render: () => statusPanel(withState('paused', 'setup_required'))
})

/** A Codex-harness bot waiting on a login: the copy names Codex, not Claude. */
export const statusPausedLoginCodex = defineFixture({
  width: 600,
  render: () => {
    const bot = withState('paused', 'agent_login_needed')
    return statusPanel(
      { ...bot, policy: { ...bot.policy, harness: { ...bot.policy.harness, agent: 'codex' } } },
      STATUS
    )
  }
})

/** A Codex bot: Status, Agent login and its row's icon all name Codex. */
export const codexBot = defineFixture({
  width: 600,
  render: () => {
    const bot = withState('enabled')
    return statusPanel(
      {
        ...bot,
        policy: {
          ...bot.policy,
          harness: { ...bot.policy.harness, agent: 'codex' },
          payer: { ...bot.policy.payer, agent: 'codex' }
        },
        agentLogin: bot.agentLogin && {
          ...bot.agentLogin,
          holder: bot.agentLogin.holder && { ...bot.agentLogin.holder, agent: 'codex' }
        }
      },
      STATUS
    )
  }
})
