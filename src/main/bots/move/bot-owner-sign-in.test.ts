// The offer of a bot with this computer's own sign-in, connector token and RPC method: only the cloud is a stand-in.
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import type { BotMoveOffered } from '#shared/rpc-contract/bot-move-start'
import { ConnectorCloud } from '../../connector-cloud/connector-cloud'
import {
  connectorAccount,
  desktopConnectorCredentials
} from '../../connector-cloud/connector-token-mint'
import { fakeMachine, fakeSeam } from '../../connector-cloud/fake-connector-seam.test-fixture'
import { initializeActiveTeamProfile } from '../../orca-profiles/cloud-auth/active-team-capabilities'
import { getOrcaCloudAuthConfig } from '../../orca-profiles/cloud-auth/profile-cloud-auth-config'
import { linkOrcaProfileToCloud } from '../../orca-profiles/cloud-auth/profile-cloud-index'
import {
  readCloudSession,
  signInCloudSession
} from '../../orca-profiles/cloud-session/profile-cloud-session-owner'
import { OrcaAccountService } from '../../orca-profiles/orca-account-service'
import { ensureActiveOrcaProfile } from '../../orca-profiles/profile-index-store'
import { initOrcaProfilePaths } from '../../orca-profiles/profile-storage-paths'
import { Store } from '../../persistence/loading-store/store'
import { closeTestStores, createSqliteTestStore } from '../../persistence/persistence-test-harness'
import { loadOrCreateHostInstallationId } from '../../runtime/hosts/platform-probe/host-descriptor'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { RpcContext } from '../../runtime/rpc/core'
import { BOT_MOVE_METHODS } from '../../runtime/rpc/methods/bot-move'
import { takeOfferedBot } from './bot-move-server'

// It has no chats, and their store needs a built app.
vi.mock('../../runtime/rpc/methods/chat-move', async (load) => ({
  ...(await load<Record<string, unknown>>()),
  endBotChats: async () => {}
}))

const ACME = 'org_acme'
const HOME_TEAM = 'org_home'
const teams = [ACME, HOME_TEAM].map((orgId) => ({ orgId, name: orgId, role: 'member' as const }))
const capabilities = { flags: {}, teamPolicy: { orgIds: [] }, refreshedAt: 1 }
const MOVE = '5b0f2f0e-58c5-4d0e-8f3b-7c1f6f8f2a01'
const THERE = 'bc7a8696-8465-4f75-b359-2ae9906c08d1'

let root: string
let server: Server
/** The team selected at the cloud. A token speaks for the one of its time. */
let team: string
let asked: string[]
let opens: () => { status: number; body: object }
beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'orca-bot-owner-sign-in-'))
  installFakeAppEnvironment({ getPath: () => root })
  initOrcaProfilePaths()
  asked = []
  opens = () => ({ status: 200, body: { state: 'open', here: true } })
  server = createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const chunk of req) {
      chunks.push(chunk)
    }
    const body = JSON.parse(Buffer.concat(chunks).toString() || '{}')
    const path = req.url!.split('/').slice(3)
    const reply = (status: number, answer: object) => {
      res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(answer))
    }
    if (path[0] === 'auth') {
      if (path[1] === 'org') {
        team = body.orgId
        return reply(200, { cloud: cloudUser(team), organizations: teams, capabilities })
      }
      // ast-grep-ignore: test-no-wall-clock -- the sign-in code compares it with the live clock
      return reply(200, { connectorToken: `for:${team}`, expiresAt: Date.now() + 300_000 })
    }
    asked.push(`${path[0]} ${body.step ?? req.method}`)
    const isIts = req.headers.authorization === `Bearer for:${body.orgId}`
    if (body.orgId && !isIts) {
      return reply(403, { error: 'team_not_active' })
    }
    if (path.includes('take-overs')) {
      return reply(200, { state: 'taken', here: true })
    }
    if (body.step === 'open_offer') {
      const { status, body: answer } = opens()
      return reply(status, answer)
    }
    return path[0] === 'bot-offers'
      ? reply(200, { state: 'offered' })
      : reply(404, { error: 'unknown_move' })
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  vi.stubEnv('ORCA_CLOUD_ALLOW_PLAINTEXT_SESSION', '1')
  vi.stubEnv('ORCA_CLOUD_API_URL', `http://127.0.0.1:${port}`)
  vi.stubEnv('ORCA_CLOUD_CLIENT_ID', 'orca-desktop')
})
afterEach(async () => {
  await closeTestStores()
  server.closeAllConnections()
  await new Promise((done) => server.close(done))
  vi.unstubAllEnvs()
  rmSync(root, { recursive: true, force: true })
})

const cloudUser = (activeOrgId: string) => ({
  userId: 'maya',
  cloudProfileId: 'profile-maya',
  email: 'maya@acme.example',
  activeOrgId,
  linkedAt: 1
})

function signedIn(activeTeam: string) {
  team = activeTeam
  const user = cloudUser(activeTeam)
  const { profile } = ensureActiveOrcaProfile(root)
  signInCloudSession(profile.id, root, {
    accessToken: 'access',
    refreshToken: 'refresh',
    // ast-grep-ignore: test-no-wall-clock -- the sign-in code compares it with the live clock
    expiresAt: Date.now() + 3_600_000,
    cloud: user,
    organizations: teams,
    capabilities
  })
  linkOrcaProfileToCloud(profile.id, user, root, capabilities)
  const stored = readCloudSession(profile.id, root)
  initializeActiveTeamProfile(
    root,
    ensureActiveOrcaProfile(root).profile
  )(stored.status === 'found' ? stored.session : undefined)
  const auth = getOrcaCloudAuthConfig()
  if (!auth.configured) {
    throw new Error(auth.setupMessage)
  }
  const seam = fakeSeam()
  let isSignedOut = false
  const cloud = new ConnectorCloud({
    userDataPath: root,
    machine: fakeMachine(() => seam),
    origin: auth.config.apiBaseUrl,
    account: () => (isSignedOut ? null : connectorAccount(root)),
    isFenced: () => false,
    fetchImpl: fetch,
    ...desktopConnectorCredentials(auth.config, root)
  })
  const account = new OrcaAccountService({
    openBrowser: async () => {},
    userDataPath: () => root,
    hooks: { onAuthMutation: () => cloud.accountChanged() }
  })
  return { cloud, account, signOut: () => (isSignedOut = true) }
}

// The bot would stay, and say that the team isn't selected, right after Orca selected it.
it('takes the bot with the team that it just selected', async () => {
  const { cloud, account } = signedIn(HOME_TEAM)
  const store = createSqliteTestStore(Store, { dataFile: join(root, 'orca-data.json') })
  const move = {
    moveId: MOVE,
    botId: 'c1b0a7de-6f0e-4d0c-9a53-0d9f5f0f4a11',
    installationId: THERE,
    targetInstallationId: THERE,
    account: 'ada',
    taker: {
      account: 'maya',
      offerId: MOVE,
      orgId: ACME,
      orgName: 'Acme',
      ownerName: 'Ada',
      computer: 'Office Mac'
    }
  }
  const select = async (orgId: string) => {
    expect(await account.selectOrg(orgId)).toMatchObject({ status: 'selected' })
  }
  expect(await takeOfferedBot(cloud, store, move, select)).toEqual({ state: 'taken', here: true })
  expect(asked).toHaveLength(2)
})

// The bot of an open offer couldn't be fetched because its owner looks at another team, or one whose offer
// ended elsewhere would go.
it('opens the move of an offer whatever team its owner has selected, and asks anew each time', async () => {
  const { cloud, account, signOut } = signedIn(ACME)
  const store = createSqliteTestStore(Store, { dataFile: join(root, 'orca-data.json') })
  const runtime = new OrcaRuntimeService(store)
  const { bots } = runtime.parts
  bots.setConnectorCloud(cloud)
  const { records } = bots
  const bot = await records.create({ name: 'Scout', agent: 'claude' })
  const installationId = await loadOrCreateHostInstallationId(root)
  const offer = { orgId: ACME, to: 'lea', installationId }
  expect(await records.ownerOffers.make(bot.id, offer)).toBeNull()
  const { offerId } = records.ownerOffers.of(bot.id)!
  const move = {
    moveId: MOVE,
    botId: bot.id,
    installationId,
    targetInstallationId: THERE,
    account: 'maya',
    taker: {
      account: 'lea',
      offerId,
      orgId: ACME,
      orgName: 'Acme',
      ownerName: 'Maya',
      computer: 'Office Mac'
    }
  }
  const step = async (
    params: Extract<BotMoveOffered['call'], { method: 'botMove.step' }>['params']
  ) => {
    const said: unknown[] = []
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a step reads only who asks and the runtime
    const ctx = {
      caller: { kind: 'desktop' },
      callerScope: { kind: 'bot-share', botId: bot.id, accountId: 'lea' },
      runtime
    } as unknown as RpcContext
    const call = { method: 'botMove.step', params } as const
    await BOT_MOVE_METHODS[1].handler({ botId: bot.id, offerId, call }, ctx, (reply: unknown) =>
      said.push(reply)
    )
    return said.at(-1)
  }
  await account.selectOrg(HOME_TEAM)
  expect(await step({ action: 'account', installationId })).toEqual({ account: 'maya' })
  // It may have been switched off since the person was asked: nothing of the bot is read then.
  const look = { action: 'look', installationId, botId: bot.id } as const
  /** Allowed: it goes on to the chats, whose history can't be read in this test. */
  const looked = () =>
    step(look).then(
      () => false,
      () => true
    )
  const standing = vi.spyOn(records.ownerOffers, 'standing')
  const stands = { canAsk: false, offer: records.ownerOffers.of(bot.id), declined: undefined }
  standing.mockReturnValue({ ...stands, isOn: false, canAnswer: false })
  expect(await step(look)).toEqual({ reason: 'cancelled' })
  standing.mockReturnValue({ ...stands, isOn: null, canAnswer: false })
  expect(await step(look)).toEqual({ reason: 'offline' })
  standing.mockReturnValue({ ...stands, isOn: true, canAnswer: true })
  expect(await looked()).toBe(true)
  const locked = () =>
    store.parts.bots.saveBotOfferRow('botDeparture', bot.id, { move, state: 'locked' })
  locked()
  standing.mockReturnValue({ ...stands, isOn: false, canAnswer: false })
  expect(await looked()).toBe(true)
  standing.mockRestore()
  expect(await step({ action: 'open', move })).toMatchObject({ state: 'open' })

  // The next try, once the offer ended without this computer. Its answer comes after a newer offer was made.
  locked()
  const answered = Promise.withResolvers<void>()
  const { end } = records.ownerOffers
  const late = vi.spyOn(records.ownerOffers, 'end').mockImplementation(async (...which) => {
    await answered.promise
    await end(...which)
  })
  opens = () => ({ status: 409, body: { error: 'not_offered' } })
  const refused = step({ action: 'open', move })
  await vi.waitFor(() => expect(late).toHaveBeenCalled())
  const newer = { ...offer, accountId: 'maya', offerId: THERE }
  store.parts.bots.saveBotOfferRow('botOwnerOffer', bot.id, newer)
  answered.resolve()
  expect(await refused).toEqual({ reason: 'cancelled' })
  expect(records.ownerOffers.of(bot.id)).toEqual(newer)
  store.parts.bots.saveBotOfferRow('botOwnerOffer', bot.id, {
    ...offer,
    accountId: 'maya',
    offerId
  })
  late.mockRestore()
  expect(await step({ action: 'open', move })).toEqual({ reason: 'cancelled' })
  expect(records.ownerOffers.of(bot.id)).toBeUndefined()
  expect(records.departures.moveOf(bot.id)).toBeUndefined()

  store.parts.bots.saveBotOfferRow('botOwnerOffer', bot.id, {
    ...offer,
    accountId: 'maya',
    offerId
  })
  signOut()
  expect(await step({ action: 'account', installationId })).toEqual({ account: null })
})
