import { defineFixture } from '../../component-fixtures/component-fixture'
import { RouteView } from '../../../../shared/cloud-bots/cloud-bots-wire'
import { CloudBotSlackChannels } from './CloudBotSlackChannels'
import { CloudBotSlackConnectDialog, CloudBotSlackSection } from './CloudBotSlackSection'
import { installCloudBotsFixtureApi, ok } from './cloud-bots-api-fixtures'
import type { CloudBotSlack, CloudBotSlackConnect } from './use-cloud-bot-slack'

const BOT = 'cb_0123456789abcdef01234567'
const noop = (): void => {}
const CLOSED: CloudBotSlackConnect = {
  open: false,
  reconnectTeamId: null,
  error: null,
  busy: false
}

type App = {
  teamId: string
  teamName?: string | null
  appId: string | null
  installed: boolean
  expiresAt: number | null
}

function slack(apps: App[], patch: Partial<CloudBotSlack> = {}): CloudBotSlack {
  return {
    apps: { state: 'ready', value: { apps }, refreshing: false, reload: noop },
    unavailable: false,
    connect: CLOSED,
    openConnect: noop,
    closeConnect: noop,
    submitToken: noop,
    install: noop,
    saveChannels: async () => true,
    stopListening: noop,
    pending: new Set(),
    ...patch
  }
}

const ROUTE = RouteView.parse({
  routeId: 'cbo_0123456789abcdef01234567',
  source: 'slack',
  scope: { source: 'slack', teamId: 'T01ACME', appId: 'A01BOT', channelIds: ['C1', 'C2'] },
  eventPolicy: { mention: 'react', message: 'context' },
  conversationMode: 'thread',
  state: 'enabled',
  createdAt: 1,
  updatedAt: 2
})

const section = (value: CloudBotSlack, routes: RouteView[] = []) => (
  <div className="p-4">
    <CloudBotSlackSection botId={BOT} routes={routes} slack={value} />
  </div>
)

export const notConnected = defineFixture({ width: 560, render: () => section(slack([])) })

export const waitingForInstall = defineFixture({
  width: 560,
  render: () =>
    section(slack([{ teamId: 'T01ACME', appId: 'A01BOT', installed: false, expiresAt: 2e12 }]))
})

export const listening = defineFixture({
  width: 560,
  render: () =>
    section(
      slack([
        { teamId: 'T01ACME', teamName: 'Acme', appId: 'A01BOT', installed: true, expiresAt: null },
        { teamId: 'T02LABS', appId: 'A02BOT', installed: true, expiresAt: null }
      ]),
      [ROUTE]
    )
})

export const channels = defineFixture({
  width: 560,
  setup: () =>
    installCloudBotsFixtureApi({
      listSlackChannels: () =>
        ok({
          channels: [
            { id: 'C1', name: 'eng-payments', isPrivate: false, isShared: false },
            { id: 'C2', name: 'payments-oncall', isPrivate: true, isShared: false },
            { id: 'C3', name: 'acme-partners', isPrivate: false, isShared: true }
          ],
          nextCursor: 'next'
        })
    }),
  render: () => (
    <div className="p-4">
      <div className="rounded-lg border border-border">
        <CloudBotSlackChannels
          botId={BOT}
          teamId="T01ACME"
          selected={['C1']}
          saving={false}
          onSave={async () => true}
          onCancel={noop}
        />
      </div>
    </div>
  )
})

export const connectDialog = defineFixture({
  width: 560,
  render: () => (
    <CloudBotSlackConnectDialog
      slack={{ connect: { ...CLOSED, open: true }, closeConnect: noop, submitToken: noop }}
    />
  )
})

export const reconnectDialog = defineFixture({
  width: 560,
  render: () => (
    <CloudBotSlackConnectDialog
      slack={{
        connect: {
          open: true,
          reconnectTeamId: 'T01ACME',
          busy: false,
          error: 'Slack refused that token. Generate a new one and paste it.'
        },
        closeConnect: noop,
        submitToken: noop
      }}
    />
  )
})
