// Microsoft Teams on this computer: nothing of it without the cloud's switch, and what is saved with it.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { partitionPersistedBots, type Bot } from '#shared/bot-types'
import { ConnectorAccessRequestList } from '#shared/connector-bot-access-contract'
import { grantAccessRequest } from '#shared/bots/access/bot-access-request'
import { botLinkedPlaces } from '#shared/bot-roster'
import {
  CONNECTOR_CONNECT_SOURCES,
  CONNECTOR_PATHS
} from '#shared/connectors/connector-cloud-contract'
import { availableChatAppCommands, refSourceOf } from '#shared/connectors/chat-app-registry'
import { stampBotLinkOwners } from '#shared/bot-link-owners'
import { applyBotUpdates, type BotHostUpdates } from '#shared/rpc-contract/bots-params'
import { botAccountSwitchBlocker } from '../bots/chats/bot-account-switch-blocker'
import type { RpcContext } from '../runtime/rpc/core'
import { ConnectorBotTeamsSetupRequestSchema } from '../../../cloud/packages/connector-contract/src/teams-messages'
import { BOT_CONNECT_METHODS } from '../runtime/rpc/methods/bots/connectors/bots-connect'
import { BOT_TEAMS_METHODS } from '../runtime/rpc/methods/bots/connectors/bots-teams'
import { ConnectorCloud } from './connector-cloud'
import { connectorHello, connectorHelloSaid } from './connector-hello'
import { connectorBots } from './connector-places'
import { base, SERVER_NOW } from './polling/connector-poll-client.test-fixture'
import { DeepLinkState } from '../startup/deep-link-state'
import { ConnectorTurnEvents } from './connector-turn-events'
import { FakeConnectorCloud } from './fake-connector-cloud.test-fixture'
import { fakeMachine, fakeSeam } from './fake-connector-seam.test-fixture'

const guid = (n: number) => `${String(n).padStart(8, '0')}-0000-4000-8000-000000000000`
const [ACME, GLOBEX] = [guid(1), guid(2)]
const STATE_PATH = `${CONNECTOR_PATHS.bots}/scout/teams`
const list = <T>(length: number, item: (index: number) => T) =>
  Array.from({ length }, (_, index) => item(index))

// As profile data holds one, read back as a launch reads it.
function savedBot(overrides: Record<string, unknown> = {}): Bot {
  const record = {
    id: 'scout',
    name: 'Scout',
    hostId: 'local',
    folder: 'scout',
    folderWorkspaceId: 'ws-1',
    agent: 'claude',
    avatar: null,
    paused: false,
    notifications: { needsPermission: true, taskComplete: false, couldNotFinish: true },
    members: [],
    slack: null,
    createdAt: 1,
    updatedAt: 1,
    ...overrides
  }
  return partitionPersistedBots([JSON.parse(JSON.stringify(record))], []).bots[0]
}

let bot: Bot
let account: string
let told: number
let fake: FakeConnectorCloud
let cloud: ConnectorCloud
let profile: string
const seam = fakeSeam()

beforeEach(() => {
  profile = mkdtempSync(join(tmpdir(), 'orca-connector-teams-'))
  bot = savedBot()
  account = 'ada'
  told = 0
  fake = new FakeConnectorCloud()
  const machine = fakeMachine(() => seam)
  machine.bots = () => connectorBots({ getBots: () => [bot] }, true, [], cloud.cloudFeatures())
  cloud = new ConnectorCloud({
    userDataPath: profile,
    machine,
    origin: fake.origin,
    account: () => account,
    isFenced: () => false,
    mintFor: (owner) => fake.mintFor(owner),
    fetchImpl: fake.fetch
  })
  cloud.connect()
})

afterEach(async () => {
  cloud.signOutStarted()
  await ConnectorTurnEvents.settled()
  rmSync(profile, { recursive: true, force: true })
})

function call(name: string, params: object, callerScope?: object): Promise<unknown> {
  const records = {
    assertEnabled: () => {},
    list: () => [bot],
    update: async (_id: string, edit: (now: Bot) => BotHostUpdates | null) => {
      const updates = edit(bot)
      bot = updates ? stampBotLinkOwners(bot, applyBotUpdates(bot, updates), () => account) : bot
    }
  }
  const countNotice = () => void told++
  const bots = {
    notifyConnectorStatusChanged: countNotice,
    getConnectorCloud: () => cloud,
    records
  }
  const runtime = { parts: { bots } }
  const method = [...BOT_TEAMS_METHODS, ...BOT_CONNECT_METHODS].find((m) => m.name === name)!
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the method's own parse.
  const parsed = method.params!.parse(params) as never
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the methods read only this much of the context.
  return Promise.resolve(method.handler(parsed, { runtime, callerScope } as unknown as RpcContext))
}
const readState = () => call('bots.teams.state', { botId: 'scout' })
const company = (companyId: string, state: string, since: number) => ({ companyId, state, since })
const answerState = (...companies: unknown[]) =>
  fake.forced.set(STATE_PATH, { status: 200, body: { companies } })
const teamsRequests = () =>
  fake.requests.filter(({ path }) => path.toLowerCase().includes('teams')).length

describe('Teams on this computer', () => {
  it('asks, says and saves nothing of Teams until the cloud lists it for the account', async () => {
    fake.features = ['slack.teams']
    const before = JSON.stringify(bot)
    const off = { ok: false, error: 'teams_off' }
    expect(await readState()).toEqual(off)
    expect(await call('bots.teams.setUp', { botId: 'scout' })).toEqual(off)
    expect(await call('bots.teams.disconnect', { botId: 'scout', companyId: ACME })).toEqual(off)
    expect(fake.hellos.length).toBeGreaterThan(0)
    expect(teamsRequests()).toBe(0)
    expect(JSON.stringify(fake.hellos)).not.toMatch(/"teams"/i)
    expect(JSON.stringify(bot)).toBe(before)
    // What setup menus, agent commands and the agent list are made from.
    const offered = [
      ...CONNECTOR_CONNECT_SOURCES,
      ...availableChatAppCommands().map(({ source }) => source),
      ...botLinkedPlaces(bot)
    ]
    expect(offered.join()).not.toMatch(/teams/i)
  })

  it('stops saying a saved company once the switch goes off', () => {
    const saved = savedBot({ teamsCompanies: [company(ACME, 'installed', 5)] })
    const said = (features: ReadonlySet<string> | null) => {
      const machine = fakeMachine(() => seam)
      machine.botList = connectorBots({ getBots: () => [saved] }, true, [], features)
      return JSON.stringify(connectorHello(machine, connectorHelloSaid(machine, features)).body)
    }
    expect(said(new Set(['slack.teams']))).not.toContain('teams')
    expect(said(new Set(['teams']))).toContain(`"source":"teams","workspaceId":"${ACME}"`)
    // The cloud then names the command that saves a picture. Said only once it listed Teams itself.
    expect(said(new Set(['teams']))).toContain('"teams.read"')
    expect(said(null)).not.toContain('"teams.read"')
    // Before the first answer, so a restart never tells the cloud that only the owner may ask.
    expect(said(null)).toContain(`"source":"teams","workspaceId":"${ACME}"`)
  })

  it('saves each readable company, and keeps them over a restart', async () => {
    fake.features = ['slack.teams', 'teams']
    const team = { id: '19:design', name: 'Design' }
    answerState(
      company('NOT-A-COMPANY', 'installed', 5),
      { ...company(ACME, 'review', 5), actionUrl: 'not a url', unreadableTeams: [team, team, {}] },
      company(GLOBEX, 'a_newer_state', 6)
    )
    const companies = [company(ACME, 'review', 5), company(GLOBEX, 'unknown', 6)]
    // Teams it can't read messages in are said, never saved.
    const said = [{ ...companies[0], unreadableTeams: [team] }, companies[1]]
    expect(await readState()).toEqual({ ok: true, value: { companies: said } })
    const links = companies.map((entry) => ({ ...entry, ownerUserId: 'ada' }))
    expect(savedBot({ ...bot }).teamsCompanies).toEqual(links)
    // A record one entry of which this build can't read loses that entry alone.
    expect(savedBot({ teamsCompanies: [{ companyId: 'x' }, ...links] }).teamsCompanies).toEqual(
      links
    )
    const person = { id: guid(7), name: 'Priya', source: 'teams', workspaceId: ACME }
    bot = savedBot({ ...bot, members: [person] })
    cloud.helloInputsChanged()
    await vi.waitFor(() =>
      expect(fake.hellos.at(-1)).toMatchObject({
        sources: ['slack', 'linear', 'github', 'discord', 'teams'],
        bots: [
          {
            members: [],
            sharedAppWorkspaces: [
              { source: 'teams', workspaceId: ACME, members: [guid(7)] },
              { source: 'teams', workspaceId: GLOBEX, members: [] }
            ]
          }
        ]
      })
    )
  })

  it('never brings back a disconnected company, an older state or another account’s answer', async () => {
    fake.features = ['teams']
    const link = { ...company(ACME, 'published', 5), ownerUserId: 'ada' }
    const person = { id: guid(7), name: 'Priya', source: 'teams', workspaceId: ACME }
    bot = savedBot({ teamsCompanies: [link], members: [person] })

    // An older answer landing late is neither saved nor shown.
    answerState({ ...company(ACME, 'review', 4), actionUrl: 'https://admin.example/old' })
    expect(await readState()).toEqual({
      ok: true,
      value: { companies: [company(ACME, 'published', 5)] }
    })
    expect(bot.teamsCompanies).toEqual([link])

    // Nor is a ninth company, which the record has no room for.
    answerState(...list(9, (n) => company(guid(n + 1), 'published', 5)))
    expect(await readState()).toMatchObject({ value: { companies: { length: 8 } } })
    expect(bot.teamsCompanies).toHaveLength(8)
    bot = savedBot({ teamsCompanies: [link], members: [person] })

    // An answer that leaves a company out takes nobody's access away.
    answerState()
    await readState()
    expect(bot.members).toEqual([person])

    // Two reads overlap: the second saves the company, Disconnect removes it, then the first lands.
    bot = savedBot()
    answerState(company(ACME, 'installed', 9))
    fake.holdAfter.add(STATE_PATH)
    const late = readState()
    await vi.waitFor(() => expect(teamsRequests()).toBe(4))
    fake.holdAfter.delete(STATE_PATH)
    await readState()
    expect(bot.teamsCompanies).toHaveLength(1)
    bot = savedBot({ ...bot, members: [person] })
    fake.forced.set(`${STATE_PATH}/${ACME}`, { status: 204 })
    expect(await call('bots.teams.disconnect', { botId: 'scout', companyId: ACME })).toEqual({
      ok: true,
      value: undefined
    })
    fake.release(STATE_PATH)
    await late
    expect(bot.teamsCompanies).toEqual([])
    expect(bot.members).toEqual([])

    answerState(company(GLOBEX, 'installed', 9))
    fake.holdAfter.add(STATE_PATH)
    const theirs = readState()
    await vi.waitFor(() => expect(teamsRequests()).toBe(7))
    account = 'sam'
    fake.release(STATE_PATH)
    expect(await theirs).toEqual({ ok: false, error: 'account_changed' })
    expect(bot.teamsCompanies).toEqual([])
  })

  it('takes a company’s people off with it when no row is saved or an add lands just after', async () => {
    fake.features = ['teams']
    const person = { id: guid(7), name: 'Priya', source: 'teams', workspaceId: ACME }
    fake.forced.set(`${STATE_PATH}/${ACME}`, { status: 204 })
    const disconnect = () => call('bots.teams.disconnect', { botId: 'scout', companyId: ACME })
    // As an older Orca leaves it: the company dropped, its people kept.
    bot = savedBot({ members: [person] })
    await disconnect()
    expect(bot.members).toEqual([])
    bot = applyBotUpdates(bot, { addMembers: [person] })
    expect(bot.members).toEqual([])
  })

  it('blocks another account while a company is saved, and hands it nothing once disconnected with Teams off', async () => {
    fake.features = ['slack.teams']
    const person = { id: guid(7), name: 'Priya', source: 'teams', workspaceId: ACME }
    const link = { ...company(ACME, 'installed', 5), ownerUserId: 'ada' }
    bot = savedBot({ teamsCompanies: [link], members: [person] })
    const blocker = botAccountSwitchBlocker({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the blocker only lists.
      bots: () => ({ list: () => [bot] }) as never,
      profileId: () => 'p1'
    })
    expect(await readState()).toEqual({ ok: false, error: 'teams_off' })
    expect(blocker.refusal('sam', 'ada')).toContain('Scout')

    const disconnected = await call('bots.teams.disconnect', { botId: 'scout', companyId: ACME })
    expect(disconnected).toEqual({ ok: true, value: undefined })
    expect(blocker.refusal('sam', 'ada')).toBeNull()
    fake.features = ['teams']
    fake.signedIn.add('sam')
    fake.hellos.length = 0
    account = 'sam'
    cloud.accountChanged()
    await vi.waitFor(() => expect(fake.hellos.length).toBeGreaterThan(1))
    expect(JSON.stringify(fake.hellos)).not.toContain(ACME)
    expect(JSON.stringify([fake.hellos, bot])).not.toContain(guid(7))
    expect(teamsRequests()).toBe(0)
  })

  it('keeps another company’s news over a disconnect, and no sign-in for a former account', async () => {
    fake.features = ['teams']
    bot = savedBot({
      teamsCompanies: [company(ACME, 'installed', 5), company(GLOBEX, 'review', 5)]
    })
    answerState(company(ACME, 'installed', 5), company(GLOBEX, 'published', 9))
    fake.holdAfter.add(STATE_PATH)
    const late = readState()
    await vi.waitFor(() => expect(teamsRequests()).toBe(1))
    fake.forced.set(`${STATE_PATH}/${ACME}`, { status: 204 })
    await call('bots.teams.disconnect', { botId: 'scout', companyId: ACME })
    fake.release(STATE_PATH)
    const globex = company(GLOBEX, 'published', 9)
    expect(await late).toEqual({ ok: true, value: { companies: [globex] } })
    expect(bot.teamsCompanies).toEqual([{ ...globex, ownerUserId: 'ada' }])

    const setUpPath = `${STATE_PATH}/setup`
    const body = { authorizeUrl: 'https://sign-in.example/ada', expiresAt: 9 }
    fake.forced.set(setUpPath, { status: 200, body })
    fake.holdAfter.add(setUpPath)
    const setUp = call('bots.teams.setUp', { botId: 'scout' })
    await vi.waitFor(() => expect(teamsRequests()).toBe(3))
    account = 'sam'
    fake.release(setUpPath)
    expect(await setUp).toEqual({ ok: false, error: 'account_changed' })
  })

  it('hands a Teams message to the agent, and skips an access request it can’t read alone', async () => {
    fake.features = ['teams']
    bot = savedBot({ teamsCompanies: [company(ACME, 'installed', 5)] })
    cloud.helloInputsChanged()
    const conversation = { source: 'teams', externalId: `${ACME}:thread-1` }
    const message = { ...base, conversation, deliveryId: 'd1', kind: 'send', text: 'hi' }
    fake.answerPoll({
      status: 200,
      body: {
        v: 1,
        serverNow: SERVER_NOW,
        holdMs: 50_000,
        deliveries: [{ ...message, expiresAt: SERVER_NOW + 300_000 }]
      }
    })
    await vi.waitFor(() =>
      expect(seam.calls.send).toHaveBeenCalledWith(
        expect.anything(),
        conversation,
        'd1',
        expect.objectContaining({ text: 'hi' })
      )
    )

    const request = {
      requestId: 'r1',
      botId: 'scout',
      source: 'slack',
      workspaceId: 'T1',
      workspaceName: '',
      requester: { id: 'U1', name: '', handle: '', detail: '' },
      createdAt: 1,
      expiresAt: 2
    }
    const requests = [{ ...request, source: 'newer' }, request]
    expect(ConnectorAccessRequestList.parse({ requests })).toEqual({ requests: [request] })
  })

  it('lets a person who asked in Teams in at the company they asked from, and nowhere else', () => {
    const asked = (workspaceId: string) =>
      ConnectorAccessRequestList.parse({
        requests: [
          {
            requestId: 'r1',
            botId: 'scout',
            source: 'teams',
            workspaceId,
            workspaceName: '',
            requester: { id: guid(9), name: 'Dana Kim', handle: '', detail: 'dana@acme.example' },
            createdAt: 1,
            expiresAt: 2
          }
        ]
      }).requests[0]!
    bot = savedBot({ teamsCompanies: [company(ACME, 'installed', 5)] })
    expect(grantAccessRequest(bot, asked(ACME))).toEqual({
      kind: 'add',
      members: [{ id: guid(9), name: 'Dana Kim', source: 'teams', workspaceId: ACME }]
    })
    expect(grantAccessRequest(bot, asked(GLOBEX))).toEqual({ kind: 'not-this-bot' })
  })

  it('reads “teams:” as a Teams ref only with a company after it', () => {
    expect(refSourceOf('teams: rollout')).toBeNull()
    expect(refSourceOf(`teams:${ACME}:channel-1`)).toBe('teams')
  })
})

it('removes a company on any success, and passes on what only its admin can delete', async () => {
  fake.features = ['teams']
  const adminUrl = 'https://admin.example/identity'
  for (const [reply, value] of [
    [{ status: 200, body: { adminUrl, newer: true } }, { adminUrl }],
    [{ status: 200, body: {} }, undefined],
    [{ status: 200, body: { adminUrl: 'not a url' } }, undefined],
    [{ status: 200, body: ['newer'] }, undefined],
    [{ status: 204 }, undefined]
  ] as const) {
    bot = savedBot({ teamsCompanies: [company(ACME, 'installed', 5)] })
    fake.forced.set(`${STATE_PATH}/${ACME}`, reply)
    const removed = await call('bots.teams.disconnect', { botId: 'scout', companyId: ACME })
    expect(removed).toEqual({ ok: true, value })
    expect(bot.teamsCompanies).toEqual([])
  }
})

describe('a Teams setup’s sign-in', () => {
  const SETUP = `${STATE_PATH}/setup`
  const REDEEM = `${CONNECTOR_PATHS.teams}/connect/redeem`
  const RESULT = 'r'.repeat(43)
  const PAGE = { authorizeUrl: 'https://sign-in.example/start', expiresAt: 9 }
  const LINKED = { identity: { userId: guid(7), name: '', handle: '' }, install: 'none' }

  beforeEach(() => {
    fake.features = ['teams']
    fake.forced.set(SETUP, { status: 200, body: PAGE })
    fake.forced.set(REDEEM, { status: 200, body: LINKED })
  })
  afterEach(() => call('bots.connect.cancel', { source: 'teams' }))

  /** Sets up Scout, and answers the trip with what the cloud was told of its return. */
  async function setUp(options: object = {}) {
    const started = await call('bots.teams.setUp', { botId: 'scout', ...options })
    const said = ConnectorBotTeamsSetupRequestSchema.parse(fake.requestsTo(SETUP).at(-1)?.body)
    expect(started).toMatchObject({ ok: true, value: { tripId: expect.any(String) } })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: matched just above.
    const { value } = started as { value: { tripId: string } }
    const comeBack = (nonce = said.loopbackNonce) =>
      fetch(`http://127.0.0.1:${said.loopbackPort}/connector/done?r=${RESULT}&n=${nonce}`)
    return { value, said, comeBack, ended: () => call('bots.connect.wait', value) }
  }

  it('asks nothing for an orca://teams/link clicked by hand, whether Teams is on or off', async () => {
    const links = new DeepLinkState()
    links.capture([`orca://teams/link?t=${RESULT}`])
    const { source, token } = links.consumeConnectorLink()!
    expect(source).toBe('teams')
    links.capture(['orca://teams/connect?p=abc_-9', 'orca://teams/connect?p=<x>'])
    expect(links.drainArguments()).toEqual(['orca://teams/connect?p=abc_-9'])
    for (const features of [['slack.teams'], ['teams']]) {
      fake.features = features
      fake.requests.length = 0
      expect(await call('bots.connect.redeem', { source, result: token })).toEqual({
        ok: false,
        error: 'expired'
      })
      expect(fake.requests).toEqual([])
    }
    // Nor is there a sign-in without an assistant to set up.
    expect(() => call('bots.connect.start', { source, switchAccount: false })).toThrow()
  })

  it('comes back to this computer, and redeems only its own return, once', async () => {
    const allowUrl = 'https://admin.example/allow'
    fake.forced.set(SETUP, { status: 200, body: { ...PAGE, allowUrl } })
    const trip = await setUp({ switchAccount: true })
    expect(trip.value).toEqual({ ...PAGE, allowUrl, tripId: expect.any(String) })
    expect(trip.said).toEqual({
      v: 1,
      loopbackPort: expect.any(Number),
      loopbackNonce: expect.any(String),
      switchAccount: true
    })
    await trip.comeBack('n'.repeat(43))
    expect(fake.requestsTo(REDEEM)).toEqual([])

    const ended = {
      ...LINKED,
      workspace: { id: ACME, name: '', urlKey: '', domain: 'acme.example' },
      teamsSetup: {
        botId: 'scout',
        company: { ...company(ACME, 'a_newer_state', 5), actionUrl: 'not a url' }
      }
    }
    fake.forced.set(REDEEM, { status: 200, body: { ...ended, newer: true } })
    await trip.comeBack()
    const teamsSetup = { botId: 'scout', company: company(ACME, 'unknown', 5) }
    expect(await trip.ended()).toEqual({
      state: 'done',
      result: { ok: true, value: { ...ended, teamsSetup } }
    })
    expect(fake.requestsTo(REDEEM).map(({ body }) => body)).toEqual([{ v: 1, result: RESULT }])
  })

  it('redeems nothing once the account changed or Teams went off', async () => {
    const other = await setUp()
    account = 'sam'
    fake.signedIn.add('sam')
    fake.features = ['slack.teams']
    const before = fake.hellos.length
    await other.comeBack()
    expect(await other.ended()).toEqual({
      state: 'done',
      result: { ok: false, error: 'account_changed' }
    })
    expect(fake.hellos).toHaveLength(before)

    fake.features = ['teams']
    cloud.accountChanged()
    const off = await setUp()
    fake.features = ['slack.teams']
    const hellos = fake.hellos.length
    bot = savedBot({ name: 'Renamed' })
    cloud.helloInputsChanged()
    await off.comeBack()
    expect(await off.ended()).toEqual({
      state: 'done',
      result: { ok: false, error: 'teams_off' }
    })
    expect(fake.hellos.length).toBeGreaterThan(hellos)

    fake.features = ['teams']
    bot = savedBot()
    cloud.helloInputsChanged()
    await setUp({ returnTo: 'client' })
    fake.features = ['slack.teams']
    bot = savedBot({ name: 'Renamed' })
    cloud.helloInputsChanged()
    expect(await call('bots.connect.redeem', { source: 'teams', result: RESULT })).toEqual({
      ok: false,
      error: 'teams_off'
    })
    expect(fake.requestsTo(REDEEM)).toEqual([])
  })

  it('redeems a link where another device opened the page, and says why the cloud refused', async () => {
    const clientLoopback = { port: 45_123, nonce: 'n'.repeat(43) }
    const trip = await setUp({ returnTo: 'client', clientLoopback })
    expect(trip.said).toEqual({ v: 1, loopbackPort: 45_123, loopbackNonce: clientLoopback.nonce })
    const redeem = () => call('bots.connect.redeem', { source: 'teams', result: RESULT })
    for (const error of ['wrong_account', 'not_the_maker', 'a_newer_error']) {
      fake.forced.set(REDEEM, { status: 409, body: { error } })
      expect(await redeem()).toEqual({ ok: false, error })
    }
    // A cloud from before setups names no assistant.
    fake.forced.set(REDEEM, { status: 200, body: LINKED })
    expect(await redeem()).toEqual({ ok: true, value: LINKED })
    expect(await redeem()).toEqual({ ok: false, error: 'expired' })
    expect(fake.requestsTo(REDEEM)).toHaveLength(4)
  })

  it('keeps a newer setup’s return when an older one is redeemed late', async () => {
    const redeem = () => call('bots.connect.redeem', { source: 'teams', result: RESULT })
    await setUp({ returnTo: 'client' })
    fake.holdAfter.add(REDEEM)
    const older = redeem()
    await vi.waitFor(() => expect(fake.requestsTo(REDEEM)).toHaveLength(1))
    await setUp({ returnTo: 'client' })
    fake.release(REDEEM)
    expect(await older).toEqual({ ok: true, value: LINKED })
    expect(await redeem()).toEqual({ ok: true, value: LINKED })
  })

  it('keeps that the company’s admin said yes over a restart', async () => {
    answerState(company(ACME, 'allowed', 5))
    await readState()
    expect(savedBot({ ...bot }).teamsCompanies).toMatchObject([company(ACME, 'allowed', 5)])
  })
})

describe('what the screens for Teams ask', () => {
  const people = [{ id: guid(8), name: 'Mia Lind', detail: 'mia@acme.example' }]
  const at = (what: string) => `${STATE_PATH}/${ACME}/${what}`
  const asks = [
    ['file', {}, { zip: 'UEsDBA==' }, undefined],
    ['name', {}, { current: false }, undefined],
    ['people', { query: 'mia' }, { people, complete: true }, { q: 'mia' }]
  ] as const
  const ask = (what: string, params: object = {}) =>
    call(`bots.teams.${what}`, { botId: 'scout', companyId: ACME, ...params })

  it.each(asks)(
    'gets the %s of one company, and saves nothing of it',
    async (what, params, body, said) => {
      fake.features = ['teams']
      fake.forced.set(at(what), { status: 200, body })
      const before = JSON.stringify(bot)
      expect(await ask(what, params)).toEqual({ ok: true, value: body })
      expect(fake.requestsTo(at(what)).map((request) => request.body ?? undefined)).toEqual([said])
      fake.forced.set(at(what), { status: 409, body: { error: 'not_ready' } })
      expect(await ask(what, params)).toEqual({ ok: false, error: 'not_ready' })
      // A cloud from before this has no such address.
      fake.forced.set(at(what), { status: 404, body: '' })
      expect(await ask(what, params)).toMatchObject({ ok: false })
      expect(JSON.stringify(bot)).toBe(before)
    }
  )

  it('asks nothing where Teams is off, and nothing for a company that is no id', async () => {
    fake.features = ['slack.teams']
    for (const [what, params] of asks) {
      expect(await ask(what, params)).toEqual({ ok: false, error: 'teams_off' })
      expect(() => ask(what, { ...params, companyId: '../../slack' })).toThrow()
    }
    expect(await call('bots.teams.linkMe', { pressed: 'sealed' })).toEqual({
      ok: false,
      error: 'teams_off'
    })
    expect(teamsRequests()).toBe(0)
  })

  it('skips a person it can’t read alone', async () => {
    fake.features = ['teams']
    const body = {
      people: [{ id: 'someone', name: 'Ivo', detail: '' }, ...people],
      complete: false
    }
    fake.forced.set(at('people'), { status: 200, body })
    expect(await ask('people', { query: '' })).toEqual({
      ok: true,
      value: { people, complete: false }
    })
  })

  it('never calls a list complete that it could not read whole', async () => {
    fake.features = ['teams']
    for (const lost of [
      { id: 'someone', name: 'Ivo', detail: '' },
      null,
      { ...people[0], name: 7 }
    ]) {
      fake.forced.set(at('people'), {
        status: 200,
        body: { people: [lost, ...people], complete: true }
      })
      expect(await ask('people', { query: '' })).toEqual({
        ok: true,
        value: { people, complete: false }
      })
    }
  })

  it.each(asks)(
    'changes nothing by asking for the %s, so no window looks again',
    async (what, params, body) => {
      fake.features = ['teams']
      fake.forced.set(at(what), { status: 200, body })
      await ask(what, params)
      fake.forced.set(at(what), { status: 503, body: { error: 'unanswered' } })
      await ask(what, params)
      expect(fake.requestsTo(at(what))).toHaveLength(2)
      expect(told).toBe(0)
    }
  )

  it.each(asks)(
    'tells a teammate no more than a code when the %s is refused',
    async (what, params) => {
      fake.features = ['teams']
      const teammate = { kind: 'bot-share', botId: 'scout' }
      const mail = 'owner@other.example'
      for (const [body, error] of [
        [{ error: 'not_ready', message: `Waiting for ${mail}` }, 'not_ready'],
        [{ error: 'unanswered' }, 'unanswered'],
        // One that Orca doesn't know could be anybody's words.
        [{ error: 'secret_proxy_7' }, 'connect_failed'],
        [{ error: `Failed for ${mail}`, message: `Failed for ${mail}` }, 'connect_failed'],
        [`<p>${mail}</p>`, expect.stringMatching(/^[a-z0-9_]+$/)]
      ] as const) {
        fake.forced.set(at(what), { status: 409, body })
        const asked = { botId: 'scout', companyId: ACME, ...params }
        expect(await call(`bots.teams.${what}`, asked, teammate)).toEqual({ ok: false, error })
      }
      // Its owner still reads why.
      fake.forced.set(at(what), { status: 409, body: { error: 'not_ready', message: 'Why' } })
      expect(await ask(what, params)).toMatchObject({ detail: 'Why' })
    }
  )

  it('takes no file bigger than the cloud makes one', async () => {
    fake.features = ['teams']
    const answer = async (chars: number) => {
      fake.forced.set(at('file'), { status: 200, body: { zip: 'A'.repeat(chars) } })
      return await ask('file')
    }
    expect(await answer(256 * 1024)).toMatchObject({ ok: true })
    expect(await answer(256 * 1024 + 4)).toMatchObject({ ok: false })
  })

  it('links who pressed “Link Orca account”, and makes no assistant', async () => {
    fake.features = ['teams']
    const start = `${CONNECTOR_PATHS.teams}/connect`
    const authorizeUrl = 'https://sign-in.example/start'
    const linked = { identity: { userId: guid(7), name: '', handle: '' }, install: 'none' }
    fake.forced.set(start, { status: 200, body: { authorizeUrl } })
    fake.forced.set(`${start}/redeem`, { status: 200, body: linked })
    const before = JSON.stringify(bot)
    expect(
      await call('bots.teams.linkMe', { pressed: 'sealed', returnTo: 'client' })
    ).toMatchObject({ ok: true, value: { authorizeUrl } })
    expect(fake.requestsTo(start).map(({ body }) => body)).toEqual([{ v: 1, pressed: 'sealed' }])
    const redeem = () => call('bots.connect.redeem', { source: 'teams', result: 'r'.repeat(43) })
    expect(await redeem()).toEqual({ ok: true, value: linked })
    expect(await redeem()).toEqual({ ok: false, error: 'expired' })
    expect(JSON.stringify(bot)).toBe(before)

    fake.forced.set(start, { status: 409, body: { error: 'expired' } })
    expect(await call('bots.teams.linkMe', { pressed: 'used' })).toEqual({
      ok: false,
      error: 'expired'
    })
  })
})

describe('the company’s name', () => {
  const SETUP = `${STATE_PATH}/setup`
  const REDEEM = `${CONNECTOR_PATHS.teams}/connect/redeem`
  const signIn = async (domain: string | undefined, since: number, id = ACME) => {
    fake.features = ['teams']
    fake.forced.set(SETUP, {
      status: 200,
      body: { authorizeUrl: 'https://sign-in.example/start', expiresAt: 9 }
    })
    fake.forced.set(REDEEM, {
      status: 200,
      body: {
        identity: { userId: guid(7), name: '', handle: '' },
        install: 'installed',
        workspace: { id, name: '', urlKey: '', domain },
        teamsSetup: { botId: 'scout', company: company(ACME, 'making', since) }
      }
    })
    await call('bots.teams.setUp', { botId: 'scout', returnTo: 'client' })
    return call('bots.connect.redeem', { source: 'teams', result: 'r'.repeat(43) })
  }
  const saved = () => savedBot({ ...bot }).teamsCompanies

  it('is kept on this computer from the one answer that says it, also over later states', async () => {
    expect(await signIn('acme.example', 5)).toMatchObject({ ok: true })
    expect(saved()).toMatchObject([{ ...company(ACME, 'making', 5), domain: 'acme.example' }])
    answerState(company(ACME, 'review', 6))
    await readState()
    expect(saved()).toMatchObject([{ ...company(ACME, 'review', 6), domain: 'acme.example' }])
    // A guest signs in again, of whom the cloud says none.
    await signIn(undefined, 7)
    expect(saved()).toMatchObject([{ since: 7, domain: 'acme.example' }])
    // The state is known already or older; the name is new.
    await signIn('acme-group.example', 6)
    expect(saved()).toMatchObject([{ since: 7, domain: 'acme-group.example' }])
    // The cloud is never told it.
    expect(JSON.stringify(fake.hellos)).not.toContain('.example')
  })

  it('is never replaced by a broken one, whose setup goes on all the same', async () => {
    await signIn('Acme.example', 5)
    let since = 5
    for (const broken of [
      '',
      'acme',
      'not a domain',
      'acme.example\n\u202espoof',
      'a'.repeat(300),
      7
    ]) {
      since++
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: what a broken cloud sends.
      expect(await signIn(broken as string, since)).toMatchObject({ ok: true })
      expect(bot.teamsCompanies).toMatchObject([{ since, domain: 'acme.example' }])
      // Read back from the disk it is none.
      const row = { ...company(ACME, 'making', since), domain: broken }
      expect(savedBot({ teamsCompanies: [row] }).teamsCompanies).toEqual([
        company(ACME, 'making', since)
      ])
    }
  })

  it('is never another company’s, and goes with a disconnect that came in between', async () => {
    await signIn('globex.example', 5, GLOBEX)
    expect(saved()).toEqual([expect.not.objectContaining({ domain: expect.anything() })])
    fake.holdAfter.add(REDEEM)
    const late = signIn('acme.example', 6)
    await vi.waitFor(() => expect(fake.requestsTo(REDEEM)).toHaveLength(2))
    fake.forced.set(`${STATE_PATH}/${ACME}`, { status: 204, body: null })
    expect(await call('bots.teams.disconnect', { botId: 'scout', companyId: ACME })).toMatchObject({
      ok: true
    })
    fake.release(REDEEM)
    await late
    expect(bot.teamsCompanies ?? []).toEqual([])
  })
})

describe('the limits of a report', () => {
  const people = (
    source: string,
    count: number,
    id: (n: number) => string,
    rows = 8
  ): Bot['members'] =>
    list(count, (n) => ({
      id: id(n),
      name: 'P',
      source,
      workspaceId: source === 'slack' ? `T${n % rows}` : guid(n % rows)
    }))
  const slackId = (n: number) => `U${String(n).padStart(31, '0')}`
  const slackApps = list(8, (n) => ({ appId: `A${n}`, teamId: `T${n}` }))
  const teamsCompanies = list(8, (n) => ({
    companyId: guid(n),
    state: 'installed' as const,
    since: 5
  }))
  // Every field at its cap, as 20 assistants with email shares and 100 automation rules say them.
  function fullest(members: Bot['members']) {
    vi.stubEnv('ORCA_TEST_TEAM_SHARING', '1')
    const full = {
      ...savedBot({ name: 'n'.repeat(64), folder: 'f'.repeat(64), slackApps, teamsCompanies }),
      linearWorkspaces: list(8, (n) => ({ workspaceId: guid(n), workspaceName: 'L' })),
      shares: list(50, (n) => ({
        kind: 'invite' as const,
        shareId: guid(n),
        email: `${String(n).padStart(64, 'a')}@${'b'.repeat(60)}.${'c'.repeat(60)}.example`,
        addedAt: 1
      })),
      members
    }
    const bots = list(20, (n) => ({ ...full, id: guid(n) }))
    const features = new Set(['slack.teams', 'teams'])
    const machine = fakeMachine(() => seam)
    const purpose = () => 'p'.repeat(1000)
    machine.botList = connectorBots({ getBots: () => bots }, true, [], features, purpose)
    machine.triggers = () =>
      list(100, (n) => ({
        id: guid(n),
        automationId: guid(n),
        botId: guid(0),
        source: 'slack' as const,
        event: 'slack.message',
        graceMinutes: 60,
        places: list(20, (place) => `slack:T1:${'C'.repeat(60)}${place}`)
      }))
    const { body } = connectorHello(machine, connectorHelloSaid(machine, features))
    vi.unstubAllEnvs()
    return {
      bytes: Buffer.byteLength(JSON.stringify(body)),
      bot: machine.botList[19],
      rules: body.triggers.length,
      largest: Math.max(...machine.botList.map((entry) => Buffer.byteLength(JSON.stringify(entry))))
    }
  }
  const rowsOf = (report: ReturnType<typeof fullest>, source: string) =>
    (report.bot?.sharedAppWorkspaces ?? []).filter((row) => row.source === source)

  it('keeps every Teams person of a full assistant within the size the cloud takes', () => {
    const report = fullest([...people('slack', 100, slackId), ...people('teams', 100, guid)])
    expect(report.bot?.sharedWith).toHaveLength(50)
    expect(rowsOf(report, 'teams').flatMap((row) => row.members)).toHaveLength(100)
    expect(rowsOf(report, 'slack').flatMap((row) => row.members)).toHaveLength(100)
    expect(report.rules).toBe(100)
    expect(report.largest).toBeLessThan(38_912)
    expect(report.bytes).toBeLessThan(1_048_576)
  })

  it('drops Teams rows first when an odd record holds more people than one may', () => {
    const report = fullest([
      ...people('slack', 200, slackId),
      ...people('linear', 200, guid),
      ...people('teams', 250, guid)
    ])
    expect(rowsOf(report, 'slack').flatMap((row) => row.members)).toHaveLength(200)
    expect(rowsOf(report, 'linear').flatMap((row) => row.members)).toHaveLength(200)
    expect(rowsOf(report, 'teams').length).toBeLessThan(8)
    expect(report.rules).toBe(100)
    expect(report.largest).toBeLessThan(38_912)
    expect(report.bytes).toBeLessThan(1_048_576)
  })

  it('counts 200 people over all services together, a company’s until it is disconnected', () => {
    const members = [
      ...people('slack', 99, slackId),
      ...people('discord', 60, (n) => String(10 ** 17 + n)),
      ...people('teams', 40, guid)
    ]
    const full = applyBotUpdates(savedBot({ slackApps, teamsCompanies, members }), {
      addMembers: people('teams', 1, () => guid(900))
    })
    expect(full.members).toHaveLength(200)
    const oneMore = { addMembers: people('teams', 1, () => guid(901)) }
    expect(() => applyBotUpdates(full, oneMore)).toThrow(/^bot_members_full:.*"bot","limit":200/)
    // One company takes 50, as the cloud does.
    const crowd = people('teams', 51, guid).map((who) => ({ ...who, workspaceId: guid(1) }))
    const crowded = savedBot({ teamsCompanies })
    expect(() => applyBotUpdates(crowded, { addMembers: crowd })).toThrow(/"workspace","limit":50/)
    // A company's five people leave with it, and make room.
    const left = applyBotUpdates(full, { teamsCompanies: teamsCompanies.slice(0, 7) })
    expect(left.members).toHaveLength(195)
    expect(applyBotUpdates(left, oneMore).members).toHaveLength(196)
  })
})
