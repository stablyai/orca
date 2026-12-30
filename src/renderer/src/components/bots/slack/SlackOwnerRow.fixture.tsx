// A bot whose owner has no Slack person linked: its Slack page and the end of its setup, for the
// owner and a teammate, and the sign-in itself, from Slack and from Microsoft Teams.
import { defineFixture } from '@/component-fixtures/component-fixture'
import { ConfirmationDialogProvider } from '../../dismiss/confirmation/confirmation-dialog'
import { withBotConnectorRuntime } from '@/lib/bot-connector-host-calls.test-fixture'
import { publishBots } from '@/lib/bot-catalog-snapshot'
import { openBotConnectorPage } from '@/lib/bots/settings/bot-connector-page'
import { publicRuntimeEnvironment } from '@/runtime/rpc/testing/paired-runtime-environment-test-fixture'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import { useAppStore } from '@/store'
import type { Bot } from '#shared/bot-types'
import type { ConnectorBotSlackState } from '#shared/connector-bot-slack-contract'
import { AccountLinkMount } from '../connectors/AccountLinkMount'
import { closeAccountLink, openAccountLink, openSlackSignIn } from '../connectors/account-link-open'
import {
  clickWhenShown,
  empty,
  named,
  Panel,
  settle,
  stub
} from '../connectors/bot-connectors-host-fixture'
import { BotSlackSetupDialog } from './BotSlackSetupDialog'
import { SlackOwnerRow } from './SlackOwnerRow'

const scout: Bot = {
  ...empty,
  id: 'bot-scout',
  name: 'Scout',
  slack: { appId: 'A1', teamId: 'T1' }
}
const shared: Bot = {
  ...scout,
  shareViewer: { accountId: 'ben', ownerName: 'Maya', teammates: [] }
}
const installed: Extract<ConnectorBotSlackState, { state: 'installed' }> = {
  state: 'installed',
  teamId: 'T1',
  teamName: 'Acme',
  appId: 'A1',
  botUserId: 'UB',
  installerUserId: 'U-ben',
  installerName: 'Ben Park',
  postAs: 'person',
  computerName: 'Studio Mac',
  needsOwner: true
}

type Trip = 'waiting' | 'linked' | 'failed'
function host(bot: Bot, trip: Trip = 'waiting', slack: ConnectorBotSlackState = installed): void {
  stub({ linearLinked: false, composio: false, bots: [bot] })
  closeAccountLink()
  openBotConnectorPage(null)
  const identity = { userId: 'U-maya', name: 'Maya Chen', handle: 'maya' }
  Reflect.set(window.api, 'botSlack', {
    members: async () => ({ ok: false, error: 'fixture' }),
    state: async () => ({ ok: true, value: slack }),
    ownerSignInOffered: async () => ({ ok: true }),
    connect: () =>
      trip === 'waiting'
        ? new Promise(() => {})
        : trip === 'linked'
          ? { ok: true, value: { identity, install: 'none' } }
          : { ok: false, error: 'expired' }
  })
  withBotConnectorRuntime(window.api)
  const call = window.api.runtime.call
  window.api.runtime.call = async (args) =>
    args.method === 'bots.teams.offered'
      ? { id: 'teams', ok: true, _meta: { runtimeId: 'fixture' }, result: { ok: true } }
      : call(args)
  publishBots([bot])
}

const page = (bot: Bot, slack?: ConnectorBotSlackState, width = 360) =>
  defineFixture({
    width: width + 40,
    setup: () => host(bot, undefined, slack),
    render: () => <Panel bot={bot} width={width} />,
    interact: async () => {
      await clickWhenShown((button) => button.textContent?.startsWith('Slack') === true)
      await settle(300)
    }
  })
export const ownerPage = page(scout)
export const teammatePage = page(shared)
export const memberPage = page({
  ...shared,
  id: 'bot-member',
  shareViewer: { accountId: 'ben', ownerName: 'Maya', teammates: [], role: 'member' }
})

// Every state its own bot: the panel keeps a bot's Slack by its id.
const { needsOwner: _, ...offered } = installed
const linked: ConnectorBotSlackState = {
  ...offered,
  postAs: 'person',
  owner: { userId: 'U-maya', name: 'Maya Chen' },
  poster: { name: 'Maya Chen' },
  computerName: 'Studio Mac'
}
const computer: ConnectorBotSlackState = { ...linked, postAs: 'computer' }
/** The cloud doesn't offer linking: the owner is You, as on every connector. */
export const notOfferedPage = page({ ...scout, id: 'bot-not-offered' }, offered)
export const linkedPage = page({ ...scout, id: 'bot-linked' }, linked)
export const computerPage = page({ ...scout, id: 'bot-computer' }, computer)
export const computerWaitingPage = page(
  { ...scout, id: 'bot-computer-waiting' },
  { ...computer, postAsPending: 'person' }
)
export const personWaitingPage = page(
  { ...scout, id: 'bot-person-waiting' },
  { ...linked, postAsPending: 'computer' }
)
export const teammateLinkedPage = page({ ...shared, id: 'bot-shared-linked' }, linked)
export const teammateComputerPage = page({ ...shared, id: 'bot-shared-computer' }, computer)

export const shortNamePage = page({ ...scout, id: 'bot-ai', name: 'AI' })
export const oneLetterPage = page({ ...scout, id: 'bot-one', name: '봇' })

const longNames = { teamName: 'Northwind International Logistics', installerName: 'Ben Park' }
const longBot: Bot = { ...scout, name: 'Quarterly Reliability Assistant' }
export const longLinkPage = page(
  { ...longBot, id: 'bot-long' },
  { ...installed, ...longNames },
  280
)
export const longComputerNarrowPage = page(
  { ...longBot, id: 'bot-long-computer' },
  {
    ...computer,
    ...longNames,
    poster: { name: 'Alexandria Montgomery-Featherstone' },
    computerName: 'Alexandria’s Studio Display Mac'
  },
  280
)
export const manyPeoplePage = page(
  {
    ...scout,
    id: 'bot-many',
    members: Array.from({ length: 50 }, (_member, index) => ({
      id: `U-${index}`,
      name: `Teammate ${index + 1}`,
      source: 'slack',
      workspaceId: 'T1'
    }))
  },
  linked
)
/** A paired browser window, whose sign-in couldn't come back to the computer. */
export const webPage = defineFixture({
  ...ownerPage,
  setup: () => {
    host(scout)
    Reflect.set(window, '__ORCA_WEB_CLIENT__', true)
  }
})

const setupEnd = (bot: Bot) =>
  defineFixture({
    width: 700,
    setup: () => host(bot),
    render: () => (
      <ConfirmationDialogProvider>
        <BotSlackSetupDialog bot={bot} teamId="T1" open onOpenChange={() => {}} />
      </ConfirmationDialogProvider>
    )
  })
export const ownerSetupEnd = setupEnd(scout)
export const teammateSetupEnd = setupEnd(shared)

const signIn = (source: 'slack' | 'teams', trip?: Trip, fromPage = false) =>
  defineFixture({
    width: 700,
    setup: () => {
      host(scout, trip)
      const { orcaProfileAuthStatus: status } = useAppStore.getState()
      const cloud = { userId: 'maya', email: 'maya@acme.example' }
      Reflect.apply(useAppStore.setState, null, [{ orcaProfileAuthStatus: { ...status, cloud } }])
    },
    render: () => (
      <>
        {fromPage ? <SlackOwnerRow bot={scout} slack={installed} owner="You" /> : null}
        <AccountLinkMount />
      </>
    ),
    interact: async () => {
      await (fromPage ? clickWhenShown(named('Link')) : openAccountLink(source, 'sealed'))
      await settle(300)
      if (fromPage) {
        await clickWhenShown(named('Cancel'))
        await settle(300)
      }
      if (trip) {
        await clickWhenShown(named('Continue with Slack'))
        await settle(300)
      }
    }
  })
export const slackSignIn = signIn('slack')
/** From Link on the Slack page, after Cancel: Link itself opens the browser at once. */
export const slackSignInFromPage = signIn('slack', undefined, true)
export const slackSignInWaiting = signIn('slack', 'waiting')
export const slackSignInDone = signIn('slack', 'linked')
export const slackSignInFailed = signIn('slack', 'failed')
export const teamsSignIn = signIn('teams')

/** On a paired computer, its own Orca account is named before anything starts. */
export const pairedSignIn = defineFixture({
  width: 700,
  setup: () => {
    host(scout)
    const environment = publicRuntimeEnvironment({
      id: 'studio',
      name: 'Studio Mac',
      pairingRevision: 1
    })
    const store = useAppStore.getState()
    store.setRuntimeEnvironments([environment])
    store.applyRuntimeHostStatusSnapshot({
      environmentId: environment.id,
      pairingRevision: 1,
      sequence: 1,
      checkedAt: 1,
      verification: 'verified',
      transport: 'ready',
      status: {
        ...createCompatibleRuntimeStatusResponse(environment.id).result,
        machineName: 'Studio Mac'
      }
    })
    const result = { state: 'signed-in', userId: 'studio', email: 'studio@acme.example' }
    const answer = async ({ method }: { method: string }) =>
      method === 'status.get'
        ? createCompatibleRuntimeStatusResponse(environment.id)
        : { id: 'a', ok: true, _meta: { runtimeId: 'studio' }, result }
    Reflect.set(window.api.runtimeEnvironments, 'call', answer)
  },
  render: () => <AccountLinkMount />,
  interact: async () => {
    openSlackSignIn('runtime:studio', { id: 'T1', name: 'Acme' })
    await settle(500)
  }
})
