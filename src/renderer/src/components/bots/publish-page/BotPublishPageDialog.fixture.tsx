// The Publish page dialog's states, against a stubbed runtime.
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { fixtureAutomation, fixtureCos } from '../../../component-fixtures/fixture-bot-panel'
import { stubBots } from '../../../component-fixtures/fixture-bots'
import { saveBotPageChoices, readBotPageChoices } from '@/lib/bots/publish-page/bot-page-choices'
import { setBotHostListing, stampBotHost } from '@/lib/bot-catalog-snapshot'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import type { Bot } from '#shared/bot-types'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import type { OrcaProfileAuthStatus } from '#shared/orca-profiles/orca-profiles'
import { ConfirmationDialogProvider } from '../../dismiss/confirmation/confirmation-dialog'
import { ORCA_CONNECTED, ORCA_SIGNED_OUT } from '../connectors/orca-sign-in.test-fixture'
import { BotPublishPageDialog } from './BotPublishPageDialog'

const bot: Bot = { ...fixtureCos, name: 'Release captain', google: true }
const remoteBot = stampBotHost('runtime:m4', bot)
const LINK = 'https://share.example.com/a/k7Qm2xR9vTb4'

const item = (uid: string, title: string, status: string) => ({ uid, title, status })

type Answers = {
  link?: string | null
  extras?: boolean
  itemsFail?: boolean
  itemsHang?: boolean
  stopFails?: boolean
}

function stub({
  link = null,
  extras = false,
  itemsFail = false,
  itemsHang = false,
  stopFails = false
}: Answers = {}): void {
  const reset = { itemTitles: extras, automations: extras, services: extras }
  saveBotPageChoices(bot, { ...readBotPageChoices(bot), ...reset })
  stubBots(
    [bot],
    { [bot.id]: 'Runs the weekly release: cuts the branch, drafts notes and chases blockers.' },
    {
      results: {
        'bots.activity': {
          activity: {
            automations: [
              fixtureAutomation('a1', 'Weekly release notes', 'FREQ=WEEKLY;BYDAY=MO;BYHOUR=9'),
              fixtureAutomation('a2', 'Morning blocker check', 'FREQ=DAILY;BYHOUR=8')
            ]
          }
        },
        'bots.tools.list': { agent: 'claude', own: [], inherited: [] },
        'bots.composio.status': { key: 'none', limit: null, added: false },
        'artifacts.getPublishedLink': { status: 'ok', value: link ? { shareUrl: link } : null },
        'artifacts.unshare': stopFails
          ? { status: 'unconfigured', message: 'Unavailable' }
          : { status: 'ok' },
        ...(itemsFail
          ? {}
          : {
              'bots.items.owner.list': {
                items: [
                  item('i1', 'Cut the 2.4 release branch', 'working'),
                  item('i2', 'Approve the release notes', 'needs_you'),
                  item('i3', 'Wait for the signing build', 'waiting')
                ],
                counts: { working: 1, waiting: 1, needs_you: 1, done: 12 },
                seenEventId: 'e0'
              }
            })
      },
      handlers: {
        ...(itemsHang ? { 'bots.items.owner.list': () => new Promise(() => {}) } : {}),
        'artifacts.publish': () => ({
          status: 'ok',
          value: { change: 'created', item: { artifact: {}, shareUrl: LINK } }
        })
      }
    }
  )
}

const settings = { ...getDefaultSettings('/home/test'), artifactSharingEnabled: true }
const TEAM_BLOCKED: OrcaProfileAuthStatus = {
  ...ORCA_CONNECTED,
  cloud: { userId: 'user_1', cloudProfileId: 'cloud_1', email: 'dev@example.com', linkedAt: 1 },
  capabilities: {
    flags: { team_settings: true, 'artifacts.share': false },
    teamPolicy: { orgIds: ['org_1'] },
    refreshedAt: 1
  }
}

function dialog(shown: Bot): React.JSX.Element {
  return (
    <ConfirmationDialogProvider>
      <div className="min-h-[720px]">
        <BotPublishPageDialog bot={shown} onClose={() => {}} />
      </div>
    </ConfirmationDialogProvider>
  )
}

const base = {
  width: 900,
  store: { settings, orcaProfileAuthStatus: ORCA_CONNECTED },
  render: () => dialog(bot)
}

async function click(name: string, last = false): Promise<void> {
  for (let tries = 0; tries < 60; tries++) {
    const buttons = [...document.querySelectorAll<HTMLButtonElement>('button')].filter(
      (button) => button.textContent?.trim() === name && !button.disabled
    )
    const button = last ? buttons.at(-1) : buttons[0]
    if (button) {
      button.click()
      return
    }
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 500))

export const notPublished = defineFixture({ ...base, setup: () => stub(), interact: settle })
export const everythingShown = defineFixture({
  ...base,
  setup: () => stub({ extras: true }),
  interact: settle
})
export const published = defineFixture({
  ...base,
  setup: () => stub({ link: LINK }),
  interact: settle
})
export const signedOut = defineFixture({
  ...base,
  store: { settings, orcaProfileAuthStatus: ORCA_SIGNED_OUT },
  setup: () => stub(),
  interact: settle
})
export const sharingOff = defineFixture({
  ...base,
  store: {
    settings: { ...settings, artifactSharingEnabled: false },
    orcaProfileAuthStatus: ORCA_CONNECTED
  },
  setup: () => stub(),
  interact: settle
})
export const teamBlocked = defineFixture({
  ...base,
  store: { settings, orcaProfileAuthStatus: TEAM_BLOCKED },
  setup: () => stub(),
  interact: settle
})
export const loading = defineFixture({
  ...base,
  setup: () => stub({ itemsHang: true }),
  interact: settle
})
export const hostOffline = defineFixture({
  ...base,
  render: () => dialog(remoteBot),
  setup: () => {
    stub()
    setBotHostListing({
      hosts: [
        { hostId: LOCAL_EXECUTION_HOST_ID, state: 'live' },
        { hostId: remoteBot.hostId, state: 'offline' }
      ],
      updateNeeded: []
    })
  },
  interact: settle
})
export const itemsUnreadable = defineFixture({
  ...base,
  setup: () => stub({ itemsFail: true }),
  interact: settle
})
export const stopConfirm = defineFixture({
  ...base,
  setup: () => stub({ link: LINK }),
  interact: async () => {
    await click('Stop publishing')
    await settle()
  }
})
export const stopFailed = defineFixture({
  ...base,
  setup: () => stub({ link: LINK, stopFails: true }),
  interact: async () => {
    await click('Stop publishing')
    await settle()
    await click('Stop publishing', true)
    await settle()
  }
})
