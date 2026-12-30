import { createElement } from 'react'
import { act, create } from 'react-test-renderer'
import { expect, it, vi } from 'vitest'
import type { Translate } from '../../i18n/mobile-i18n'
import * as rpc from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { botConnectorEntries } from '../../../../src/shared/bots/connectors/bot-connector-entries'
import { BOTS_TEAMS_PEOPLE_RUNTIME_CAPABILITY } from '../../../../src/shared/bot-runtime-capabilities'
import { HostStatusGatesContext } from '../../components/host-connection/host-protocol-gates-context'
import type { HostStatusGates } from '../../transport/connection/host-status-gates'
import { triage } from '../send-to-bot/task-bot.test-fixture'
import { publishHostBots } from '../core/host-bot-store'
import { hostBotsKey } from '../core/host-bots-read'
import { botsListRead, type PhoneBot } from '../core/host-bots-operations'
import { useWhoCanAskConnectors } from './use-who-can-ask-connectors'
import { whoCanAskConnectors, type WhoCanAskConnector } from './who-can-ask-connectors'

vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }))

const COMPANY = '11111111-1111-4111-8111-111111111111'
const OTHER = '33333333-3333-4333-8333-333333333333'
const MAYA = '22222222-2222-4222-8222-222222222222'
const t: Translate = (_key, fallback, options) =>
  fallback.replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(options?.[name]))

const listsOf = (
  canFind: boolean,
  {
    state = 'installed',
    off = false,
    listedIn = OTHER,
    domain
  }: { state?: 'installed' | 'review'; off?: boolean; listedIn?: string; domain?: string } = {}
) => {
  const client = rpc.createFakeRpcClient()
  const none = { value: null, checking: false }
  const bot = {
    ...triage,
    teamsCompanies: [
      { companyId: COMPANY, state, since: 1, domain: 'harbor.example' },
      { companyId: OTHER, state: 'installed', since: 1, domain }
    ],
    members: [{ id: MAYA, name: 'Maya', source: 'teams', workspaceId: listedIn }]
  } satisfies PhoneBot
  const lists = whoCanAskConnectors({
    client,
    bot,
    hostName: 'Desk',
    t,
    slack: { view: { status: 'loading' } },
    linear: none,
    github: none,
    chatApps: { canFind: true, discordOwnerIds: [] },
    teams: { canFind, off }
  }).filter(({ kind }) => kind === 'teams')
  return { client, bot, lists }
}

it('finds people in one company, and adds them to that company alone', async () => {
  const { client, lists } = listsOf(true)
  expect(lists.map(({ key, listed }) => [key, listed.length])).toEqual([
    [`teams:${COMPANY}`, 0],
    [`teams:${OTHER}`, 1]
  ])
  const [harbor] = lists
  expect(harbor?.stamp).toEqual({ source: 'teams', workspaceId: COMPANY })
  expect(harbor?.emptyHint?.detail).toMatch(/^Only people in a team/)
  const found = harbor?.search?.('may')
  const [request] = client.requests
  expect(request?.args.slice(0, 2)).toEqual([
    'bots.teams.people',
    { botId: triage.id, companyId: COMPANY, query: 'may' }
  ])
  const people = [{ id: MAYA, name: 'Maya', detail: 'maya@harbor.example' }]
  request?.resolve(rpc.rpcSuccess('1', { ok: true, value: { people, complete: true } }))
  expect(await found).toEqual({
    ok: true,
    value: {
      members: [{ id: MAYA, name: 'Maya', handle: 'maya@harbor.example' }],
      complete: true
    }
  })
})

it('asks nobody on an older computer, or before the company has the assistant', () => {
  const [older] = listsOf(false).lists
  expect(older).toMatchObject({ search: null, needsUpdate: true, notYet: '' })
  // Updating would not help one whose setup isn't finished.
  const [unfinished] = listsOf(false, { state: 'review' }).lists
  expect(unfinished?.notYet).toMatch(/^Finish setup first/)
  expect(unfinished).not.toHaveProperty('needsUpdate')
  const [waiting, ready] = listsOf(true, { state: 'review' }).lists
  expect(waiting?.search).toBeNull()
  expect(waiting?.notYet).toMatch(/^Finish setup first/)
  expect(ready?.search).not.toBeNull()
})

it.each([
  ['installed', true],
  ['review', true],
  ['installed', false],
  ['review', false]
] as const)(
  'only lists who is already there while Teams is off for the account: %s, relayed whole: %s',
  (state, canFind) => {
    const { lists } = listsOf(canFind, { off: true, state, listedIn: COMPANY })
    expect(lists).toHaveLength(1)
    expect(lists[0]).toHaveProperty('off')
    expect(lists[0]).toMatchObject({ key: `teams:${COMPANY}`, search: null, notYet: '' })
    expect(lists[0]).not.toHaveProperty('needsUpdate')
  }
)

it('tells two companies of one domain apart, in Connectors and where access is given', () => {
  const { bot, lists } = listsOf(true, { domain: 'harbor.example' })
  expect(lists.map(({ workspace }) => workspace)).toEqual([COMPANY, OTHER])
  const rows = botConnectorEntries(bot, {
    slack: () => ({ workspace: null, needsOwner: false, updateNeeded: false }),
    linearNeedsOwner: () => false,
    github: { installations: [], needsOwner: false },
    google: null,
    composio: { key: undefined, added: false, unread: false, connections: [] },
    tools: null,
    words: { webhooks: '', viaComposio: '', composioApps: '', titleSeparator: ' · ' }
  }).filter(({ kind }) => kind === 'teams')
  expect(rows.map(({ key, title }) => [key, title.name])).toEqual([
    [`teams:${COMPANY}`, COMPANY],
    [`teams:${OTHER}`, OTHER]
  ])
})

// An older computer, or one that Orca Cloud hasn't answered yet, says nothing of Teams: that is not off.
it.each([
  [true, false],
  [false, true],
  [undefined, false]
])('takes Teams for off only where the computer said so: %s', async (teams, isOff) => {
  const { bot } = listsOf(true)
  const read = botsListRead.interpret(
    rpc.rpcSuccess('1', { bots: [], botsEnabled: true, ...(teams === undefined ? {} : { teams }) })
  )
  if (!read.accepted) {
    throw new Error('the list was not read')
  }
  const route = { reads: 0, hostKey: hostBotsKey('desk') }
  publishHostBots(route.hostKey, read.value)
  // The computer it is paired with is a new one, whichever runs the assistant.
  const gates: HostStatusGates = {
    hostCapabilities: [BOTS_TEAMS_PEOPLE_RUNTIME_CAPABILITY],
    floatingWorkspaceEnabled: false,
    desktopAppVersion: null,
    compatVerdict: { kind: 'ok' },
    hostProtocolWindow: {},
    statusPending: false,
    statusReadable: true
  }
  let lists: WhoCanAskConnector[] = []
  const Page = () => {
    lists = useWhoCanAskConnectors(null, bot, route, 'Desk', t)
    return null
  }
  await act(
    async () =>
      void create(createElement(HostStatusGatesContext, { value: gates }, createElement(Page)))
  )
  expect(lists.filter(({ kind }) => kind === 'teams').map(({ off }) => off === true)).toEqual(
    // Off, a company nobody was added in isn't shown.
    isOff ? [true] : [false, false]
  )
})
