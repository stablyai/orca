// A sign-in links the right person: a teammate setting a shared bot up in Teams signs in as themselves. The owner's own route would link
// them to the owner's account, so no call of theirs may ever reach it.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { CONNECTOR_PATHS } from '#shared/connectors/connector-cloud-contract'
import { BotShareRoles } from '../bots/team-share/bot-share-roles'
import type { RpcContext } from '../runtime/rpc/core'
import { BOT_CONNECT_METHODS } from '../runtime/rpc/methods/bots/connectors/bots-connect'
import { BOT_SLACK_METHODS } from '../runtime/rpc/methods/bots/connectors/bots-slack'
import { BOT_TEAMS_METHODS } from '../runtime/rpc/methods/bots/connectors/bots-teams'

const ACME = '00000001-0000-4000-8000-000000000000'
const TEAMS = `${CONNECTOR_PATHS.bots}/scout/teams`
const PAGE = { authorizeUrl: 'https://sign-in.example/start', expiresAt: 9 }
const OWNER = undefined
const BO = { kind: 'bot-share', accountId: 'bo', botId: 'scout' }
const CY = { ...BO, accountId: 'cy' }
// Cy's workspace as others see it: they act as themselves there.
const BO_AT_CY = { ...CY, viewedBy: { accountId: 'bo' } }
const OWNER_AT_CY = { ...CY, viewedBy: 'owner' }

let features: Set<string>
let switchedOn: string[]
let reachable: boolean
let signedIn: string
let beforeSending: () => unknown
let asked: string[]
let sent: unknown[]
let answers: Record<string, object>
let shareRoles: Pick<BotShareRoles, 'endWithAccess'>

afterEach(() => vi.unstubAllEnvs())
beforeEach(() => {
  features = new Set(['teams', 'teams.teammateSetup'])
  switchedOn = []
  reachable = true
  signedIn = 'ada'
  beforeSending = () => {}
  asked = []
  sent = []
  shareRoles = { endWithAccess: () => {} }
  answers = {
    [`${CONNECTOR_PATHS.github}/connect`]: { ok: true, value: PAGE },
    [`${TEAMS}/setup`]: { ok: true, value: PAGE },
    [`${TEAMS}/teammate-setup`]: { ok: true, value: PAGE }
  }
})

const cloud = {
  signedInAccount: () => signedIn,
  hasActiveHello: () => true,
  knownAccount: () => 'ada',
  origin: () => 'https://connect.example',
  cloudFeatures: () => features,
  refreshCloudFeatures: async () => {
    features = new Set([...features, ...(reachable ? switchedOn : [])])
    return reachable
  },
  withConnection: (run: () => Promise<unknown>) => run(),
  call: async (
    path: string,
    body?: unknown,
    _schema?: unknown,
    options?: { beforeSend?: () => object | undefined }
  ) => {
    await beforeSending()
    const refused = options?.beforeSend?.()
    if (refused) {
      return refused
    }
    asked.push(path)
    sent.push(body)
    return answers[path]
  }
}

function call(name: string, params: object, callerScope: object | undefined): Promise<unknown> {
  const records = {
    assertEnabled: () => {},
    list: () => [],
    update: async () => null,
    shareRoles
  }
  const bots = {
    getConnectorCloud: () => cloud,
    notifyConnectorStatusChanged: () => {},
    records
  }
  const runtime = { parts: { bots } }
  const methods = [...BOT_TEAMS_METHODS, ...BOT_CONNECT_METHODS, ...BOT_SLACK_METHODS]
  const method = methods.find((entry) => entry.name === name)!
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the method's own parse.
  const parsed = method.params?.parse(params) as never
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the methods read only this much of the context.
  return Promise.resolve(method.handler(parsed, { runtime, callerScope } as unknown as RpcContext))
}
const setUp = (who: object | undefined, more: object = {}) =>
  call('bots.teams.setUp', { botId: 'scout', ...more }, who)

it('starts a teammate’s setup only on the teammates’ route, whatever they send', async () => {
  // Without returnTo too: the page is never the owner's computer's.
  expect(await setUp(BO)).toMatchObject({ ok: true, value: PAGE })
  expect(asked).toEqual([`${TEAMS}/teammate-setup`])

  // An older cloud: its bare 404, or no such feature. It can't be done yet, and nothing else is tried.
  const notYet = { ok: false, error: 'owner_sets_up' }
  answers[`${TEAMS}/teammate-setup`] = { ok: false, status: 404, error: null }
  expect(await setUp(BO)).toEqual(notYet)
  features = new Set(['teams'])
  expect(await setUp(BO)).toEqual(notYet)
  expect(await call('bots.teams.offered', {}, BO)).toEqual({
    ok: true,
    value: { ownerSetsUp: true }
  })
  expect(asked).toEqual([`${TEAMS}/teammate-setup`, `${TEAMS}/teammate-setup`])

  expect(await setUp(OWNER, { returnTo: 'client' })).toMatchObject({ ok: true })
  expect(asked.at(-1)).toBe(`${TEAMS}/setup`)
  await call('bots.connect.cancel', { source: 'teams' }, OWNER)
})

it('ends a teammate’s sign-in only for the teammate who began it', async () => {
  const redeemPath = `${CONNECTOR_PATHS.teams}/connect/redeem`
  const company = { companyId: ACME, state: 'review', since: 5, needsOwner: true }
  const actionUrl = 'https://admin.example/only-for-the-owner'
  const teamsSetup = { botId: 'scout', company: { ...company, actionUrl } }
  const linked = { identity: { userId: 'u7', name: '', handle: '' }, install: 'none' }
  answers[redeemPath] = { ok: true, value: { ...linked, teamsSetup } }
  const result = 'r'.repeat(43)
  const redeem = (who: object) => call('bots.teams.redeem', { botId: 'scout', result }, who)
  const expired = { ok: false, error: 'expired' }

  await setUp(BO)
  expect(await redeem(CY)).toEqual(expired)
  expect(await call('bots.connect.redeem', { source: 'teams', result }, OWNER)).toEqual(expired)
  await call('bots.teams.cancel', { botId: 'scout' }, CY)
  await call('bots.connect.cancel', { source: 'teams' }, OWNER)
  expect(asked).not.toContain(redeemPath)
  expect(await redeem(BO)).toEqual({
    ok: true,
    value: { ...linked, teamsSetup: { botId: 'scout', company } }
  })
  expect(await redeem(BO)).toEqual(expired)

  // A view of the teammate's own workspace makes nobody them.
  await setUp(CY)
  asked = []
  for (const viewer of [BO_AT_CY, OWNER_AT_CY]) {
    expect(await redeem(viewer)).toEqual(expired)
    await call('bots.teams.cancel', { botId: 'scout' }, viewer)
  }
  expect(asked).toEqual([])
  await call('bots.teams.cancel', { botId: 'scout' }, CY)

  // One at a time: another teammate waits, the same one starts anew, and the owner goes first.
  await setUp(BO)
  asked = []
  expect(await setUp(CY)).toEqual({ ok: false, error: 'sign_in_busy' })
  expect(asked).toEqual([])
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a started trip's answer.
  const { value } = (await setUp(BO)) as { value: { tripId: string } }
  const endFor = (who: object) =>
    call('bots.teams.wait', { botId: 'scout', tripId: value.tripId }, who)
  expect(await endFor(CY)).toEqual({ state: 'done', result: expired })
  // The owner's that never started takes nothing away; once it has, the teammate's own window is told.
  const told = endFor(BO)
  answers[`${TEAMS}/setup`] = { ok: false, status: 429, error: 'rate_limited' }
  expect(await setUp(OWNER, { returnTo: 'client' })).toMatchObject({ ok: false })
  expect(await setUp(CY)).toEqual({ ok: false, error: 'sign_in_busy' })
  answers[`${TEAMS}/setup`] = { ok: true, value: PAGE }
  expect(await setUp(OWNER, { returnTo: 'client' })).toMatchObject({ ok: true })
  const replaced = { ok: false, error: 'sign_in_replaced' }
  expect(await told).toEqual({ state: 'done', result: replaced })
  // Asked again after a dropped connection, it still says why.
  expect(await endFor(BO)).toEqual({ state: 'done', result: replaced })
  expect(await setUp(BO)).toEqual({ ok: false, error: 'sign_in_busy' })
  await call('bots.connect.cancel', { source: 'teams' }, OWNER)

  // The cloud keeps one sign-in per account, so the owner's for another service counts too.
  const github = { source: 'github', switchAccount: false, returnTo: 'client' }
  expect(await call('bots.connect.start', github, OWNER)).toMatchObject({ ok: true })
  expect(await setUp(BO)).toEqual({ ok: false, error: 'sign_in_busy' })
  await call('bots.connect.cancel', { source: 'github' }, OWNER)

  await setUp(BO)
  await call('bots.teams.cancel', { botId: 'scout' }, BO)
  expect(await redeem(BO)).toEqual(expired)
})

it('leaves a teammate’s newest sign-in waiting however many they started before it', async () => {
  const share = { kind: 'account', shareId: 'by-hand', accountId: 'bo', status: 'active' }
  shareRoles = new BotShareRoles({
    file: () => '/no-such-folder/bot-share-roles.json',
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the roles read only this much of a share.
    bots: () => [{ id: 'scout', shares: [share] }] as never,
    changed: () => {}
  })
  for (let started = 0; started < 30; started += 1) {
    await setUp(BO)
  }
  await new Promise((settled) => setImmediate(settled))
  const redeemPath = `${CONNECTOR_PATHS.teams}/connect/redeem`
  answers[redeemPath] = { ok: false, error: 'reached_the_cloud' }
  const result = 'r'.repeat(43)
  await call('bots.teams.redeem', { botId: 'scout', result }, BO)
  expect(asked).toContain(redeemPath)
  await call('bots.teams.cancel', { botId: 'scout' }, BO)
})

it('sends a Slack sign-in held to one person only to a cloud that holds it to them', async () => {
  const path = `${CONNECTOR_PATHS.slack}/connect`
  answers[path] = { ok: true, value: PAGE }
  const start = (slackPerson: object, more: object = {}) =>
    call(
      'bots.connect.start',
      { source: 'slack', switchAccount: false, returnTo: 'client', slackPerson, ...more },
      OWNER
    )
  const off = { ok: false, error: 'slack_sign_in_off' }
  // Without team sharing the window is told so, even where the cloud has it.
  switchedOn = ['slack.ownerSignIn']
  expect(await start({ pressed: 'sealed' })).toEqual(off)
  vi.stubEnv('ORCA_TEST_TEAM_SHARING', '1')
  // An older cloud drops the field and would link whoever signs in.
  switchedOn = []
  expect(await start({ pressed: 'sealed' })).toEqual(off)
  expect(sent).toEqual([])

  // Switched on since this computer's last hello: it asks again rather than refuse.
  switchedOn = ['slack.ownerSignIn']
  expect(await start({ pressed: 'sealed' })).toMatchObject({ ok: true })
  expect(await start({ teamId: 'T1' })).toMatchObject({ ok: true })
  expect(sent).toEqual([
    { v: 1, pressed: 'sealed' },
    { v: 1, teamId: 'T1' }
  ])
  await call('bots.connect.cancel', { source: 'slack' }, OWNER)

  // The person was shown another account than the computer has by now.
  sent = []
  const slackPerson = { pressed: 'sealed' }
  expect(await start(slackPerson, { expectedAccountId: 'cy' })).toEqual({
    ok: false,
    error: 'account_changed'
  })
  expect(sent).toEqual([])
})

it('sends a Slack sign-in only as the account it was started for, and says when the cloud can’t be asked', async () => {
  vi.stubEnv('ORCA_TEST_TEAM_SHARING', '1')
  const path = `${CONNECTOR_PATHS.slack}/connect`
  answers[path] = { ok: true, value: PAGE }
  const client = { switchAccount: false, returnTo: 'client' }
  const slack = { source: 'slack', ...client, slackPerson: { pressed: 'sealed' } }
  const start = () => call('bots.connect.start', slack, OWNER)
  switchedOn = ['slack.ownerSignIn']
  reachable = false
  expect(await start()).toEqual({ ok: false, error: 'cloud_unreachable' })
  reachable = true

  // Another account signs in while the start waits for its token.
  const changed = { ok: false, error: 'account_changed' }
  beforeSending = () => (signedIn = 'cy')
  expect(await start()).toEqual(changed)
  expect(asked).toEqual([])

  // Or while it waits for another start, and the first is back by the time this one is sent.
  signedIn = 'ada'
  const githubSent = Promise.withResolvers<void>()
  beforeSending = () => githubSent.promise
  const github = call('bots.connect.start', { source: 'github', ...client }, OWNER)
  const waiting = start()
  await new Promise((resolve) => setTimeout(resolve))
  signedIn = 'cy'
  beforeSending = () => (signedIn = 'ada')
  githubSent.resolve()
  expect(await github).toMatchObject({ ok: true })
  expect(await waiting).toEqual(changed)
  expect(asked).not.toContain(path)
  await call('bots.connect.cancel', { source: 'github' }, OWNER)
})

it('asks for the owner’s Slack sign-in only where this computer would take it', async () => {
  const slack = { state: 'installed', teamId: 'T1', appId: 'A1', botUserId: 'UB', needsOwner: true }
  answers[`${CONNECTOR_PATHS.bots}/scout/slack`] = { ok: true, value: { ...slack, teams: [slack] } }
  answers[CONNECTOR_PATHS.links] = { ok: false, error: 'links_off' }
  const read = async () => JSON.stringify(await call('bots.slack.state', { botId: 'scout' }, OWNER))
  expect(await read()).not.toContain('needsOwner')
  vi.stubEnv('ORCA_TEST_TEAM_SHARING', '1')
  expect((await read()).match(/needsOwner/g)).toHaveLength(2)
})

// Ben installed Scout for Maya: he was shown as its owner, and could not be added to who can ask.
it('names as a Slack bot’s owner only the one person its account links there', async () => {
  const slack = { state: 'installed', teamId: 'T1', appId: 'A1', botUserId: 'UB' }
  const ben = { installerUserId: 'U-ben', poster: { name: 'Ben Park', avatarUrl: 'https://x/ben' } }
  answers[`${CONNECTOR_PATHS.bots}/scout/slack`] = { ok: true, value: { ...slack, ...ben } }
  const link = { source: 'slack', workspaceId: 'T1', userId: 'U-maya', name: 'Maya Lin' }
  const owner = async (...links: object[]) => {
    answers[CONNECTOR_PATHS.links] = { ok: true, value: { links } }
    return call('bots.slack.state', { botId: 'scout' }, OWNER)
  }
  expect(await owner(link)).toMatchObject({
    value: { owner: { userId: 'U-maya', name: 'Maya Lin', avatarUrl: undefined } }
  })
  // Two people can share a name: only the same Slack id makes the poster's picture the owner's.
  const pictureWith = async (id: { userId?: string }) => {
    const poster = { name: 'Maya Lin', avatarUrl: 'https://x/maya', ...id }
    answers[`${CONNECTOR_PATHS.bots}/scout/slack`] = {
      ok: true,
      value: { ...slack, ...ben, poster }
    }
    return owner(link)
  }
  for (const id of [{}, { userId: 'U-other' }]) {
    expect(await pictureWith(id)).toMatchObject({ value: { owner: { avatarUrl: undefined } } })
  }
  expect(await pictureWith({ userId: 'U-maya' })).toMatchObject({
    value: { owner: { avatarUrl: 'https://x/maya' } }
  })
  const unknown = { value: { owner: undefined } }
  expect(await owner()).toMatchObject(unknown)
  expect(await owner(link, { ...link, userId: 'U-ben' })).toMatchObject(unknown)
  expect(await owner({ ...link, workspaceId: 'T2' })).toMatchObject(unknown)
})
