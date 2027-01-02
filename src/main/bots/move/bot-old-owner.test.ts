import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { ConnectorBotGoogle } from '../../connector-cloud/connector-bot-google'
import type { ConnectorCloudOptions } from '../../connector-cloud/connector-cloud'
import { createConnectorCloud } from '../../connector-cloud/connector-cloud-install'
import { ConnectorGitHubInstallations } from '../../connector-cloud/connector-github-installations'
import type { ConnectorResult } from '../../connector-cloud/connector-cloud-request'
import { initOrcaProfilePaths } from '../../orca-profiles/profile-storage-paths'
import { Store } from '../../persistence/loading-store/store'
import { closeTestStores, createSqliteTestStore } from '../../persistence/persistence-test-harness'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { BotController, type BotControllerDependencies } from '../core/bot-controller'
import { botAccountSwitchBlocker } from '../chats/bot-account-switch-blocker'
import { ensureActiveOrcaProfile } from '../../orca-profiles/profile-index-store'
import { OrcaAccountService } from '../../orca-profiles/orca-account-service'
import { localBotHomeFilesystem } from '../workspaces/bot-home'
import { botOldOwners, type TakeOverCloud } from './bot-old-owner'

let root: string
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'orca-bot-old-owner-'))
  installFakeAppEnvironment({ getPath: () => root })
  initOrcaProfilePaths()
})
afterEach(async () => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  await closeTestStores()
  rmSync(root, { recursive: true, force: true })
})

const MAYA = { accountId: 'maya', name: 'Maya Lind', orgId: 'org_acme', to: 'lea' }
const YES = { ok: true, value: { state: 'taken', here: true, mark: 'lea-1' } } as const
const no = (status: number | null, error: string | null) =>
  ({ ok: false, status, error, retryAfterMs: null }) as const

/** This computer, started on what the last run left on disk. */
function start() {
  const store = createSqliteTestStore(Store, { dataFile: join(root, 'orca-data.json') })
  const cloud: {
    account: string | null
    answer: ConnectorResult<unknown>
    asked: [string, unknown][]
  } = { account: 'maya', answer: no(409, 'not_yet'), asked: [] }
  const call = async (path: string, body: unknown) => {
    cloud.asked.push([path, body])
    return cloud.answer
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a hand-over uses only these, and its answers are of its schema.
  const reached = {
    call,
    signedInAccount: () => cloud.account,
    withConnection: async (run: () => Promise<unknown>) => await run()
  } as unknown as TakeOverCloud
  const closeOldOwner = vi.fn<NonNullable<BotControllerDependencies['closeBotForOldOwner']>>(
    async () => {}
  )
  const closeHost = vi.fn<NonNullable<BotControllerDependencies['closeForOldOwner']>>(
    async () => {}
  )
  const deps: BotControllerDependencies = {
    getStore: () => store,
    notifyBotsWritten: () => {},
    createFolderWorkspace: async (home) => store.createFolderWorkspace(home),
    deleteFolderWorkspace: async (id) => store.removeFolderWorkspace(id),
    deleteBotAutomations: async () => {},
    botsRoot: () => join(root, 'bots'),
    slackIconsRoot: () => join(root, 'icons'),
    shareRolesFile: () => join(root, 'roles.json'),
    filesystem: { ...localBotHomeFilesystem },
    accountUserId: () => cloud.account,
    connectorCloud: () => reached,
    closeForOldOwner: closeHost,
    closeBotForOldOwner: closeOldOwner
  }
  const bots = new BotController(deps)
  // Asking again waits until the test says so.
  const again: (() => void)[] = []
  const owners = botOldOwners(
    () => deps,
    (work) => work(store),
    () => new Promise((done) => again.push(done))
  )
  return { store, bots, owners, cloud, again, closeHost, closeOldOwner }
}

async function office() {
  const here = start()
  const { id } = await here.bots.create({ name: 'Scout', agent: 'claude' })
  const github = { installationId: '1', login: 'acme' }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only whose the link is counts here.
  await here.bots.update(id, () => ({ github }) as never)
  const holder = () => Reflect.get(here.store.getBots()[0]?.github ?? {}, 'ownerUserId')
  expect(holder()).toBe('maya')
  await here.owners.begin(MAYA)
  const rests = (on = here) => on.bots.departures.leaving().has(id)
  return { ...here, id, holder, rests }
}

// A bot that works as its old owner for somebody else, or for two people at once.
describe('a bot that gets a new owner on the same computer', () => {
  it('rests until the cloud has given it and what was open for the old owner is closed', async () => {
    const { id, cloud, owners, again, holder, rests, closeOldOwner, store, bots } = await office()
    cloud.account = 'lea'
    owners.settle()
    await vi.waitFor(() => expect(again).toHaveLength(1))
    expect(bots.listing().bots[0]?.belongsTo).toBe('Maya Lind')
    const { moveId } = owners.of(id)!
    const asked = [
      `/v1/connector/bots/${id}/take-overs/${moveId}`,
      { v: 1, orgId: 'org_acme', ownerId: 'maya' }
    ]
    expect([cloud.asked, rests(), holder()]).toEqual([[asked], true, 'maya'])

    cloud.answer = YES
    let close = () => {}
    closeOldOwner.mockImplementationOnce(() => new Promise((done) => (close = done)))
    again.shift()!()
    await vi.waitFor(() => expect(closeOldOwner).toHaveBeenCalledOnce())
    expect([rests(), holder(), owners.of(id)?.taken]).toEqual([true, 'lea', true])
    close()
    await vi.waitFor(() => expect(rests()).toBe(false))
    expect(store.parts.bots.getBotMarks()).toEqual([[id, { account: 'lea', mark: 'lea-1' }]])
    const [bot] = bots.listing().bots
    expect([bot?.belongsTo, bot?.pastOwners]).toEqual([
      undefined,
      [{ accountId: 'maya', name: 'Maya Lind', until: expect.any(Number) }]
    ])
  })

  it('finishes after a restart, without asking the cloud for what it has', async () => {
    const { id, cloud, owners, again, closeOldOwner, store } = await office()
    Object.assign(cloud, { account: 'lea', answer: YES })
    closeOldOwner.mockRejectedValue(new Error('disk full'))
    owners.settle()
    await vi.waitFor(() => expect(again).toHaveLength(1))
    await store.flushPendingOrThrowAsync()
    await closeTestStores()

    const next = start()
    next.cloud.account = 'lea'
    expect(next.bots.departures.leaving()).toEqual(new Set([id]))
    next.owners.settle()
    await vi.waitFor(() => expect(next.bots.departures.leaving().size).toBe(0))
    expect([next.cloud.asked, next.closeOldOwner.mock.calls.length]).toEqual([[], 1])
  })

  it('stays its old owner’s where the cloud says no, and is at work again once they are back', async () => {
    const { id, cloud, owners, again, holder, rests, closeOldOwner } = await office()
    Object.assign(cloud, { account: 'lea', answer: no(409, 'not_offered') })
    owners.settle()
    await vi.waitFor(() => expect(cloud.asked).toHaveLength(1))
    cloud.account = null
    owners.settle()
    expect([again.length, rests(), holder()]).toEqual([0, true, 'maya'])
    // Asked for once more, and refused again.
    await owners.begin(MAYA)
    expect(owners.of(id)?.accountId).toBe('maya')
    cloud.account = 'maya'
    owners.settle()
    await vi.waitFor(() => expect(rests()).toBe(false))
    expect([holder(), cloud.asked.length, closeOldOwner.mock.calls.length]).toEqual(['maya', 1, 0])
  })

  it('closes what the computer had of them before it asks for a bot, and once', async () => {
    const { id, cloud, owners, again, closeHost, rests } = await office()
    cloud.account = 'lea'
    closeHost.mockRejectedValueOnce(new Error('keychain locked'))
    owners.settle()
    await vi.waitFor(() => expect(again).toHaveLength(1))
    expect([cloud.asked, rests(), owners.of(id)?.closed]).toEqual([[], true, undefined])
    again.shift()!()
    await vi.waitFor(() => expect(again).toHaveLength(1))
    again.shift()!()
    await vi.waitFor(() => expect(cloud.asked).toHaveLength(2))
    expect([closeHost.mock.calls.length, owners.of(id)?.closed]).toEqual([2, true])
  })

  it('does not go to work for somebody who signs in while the cloud gives it', async () => {
    const { id, cloud, owners, holder, rests, closeOldOwner } = await office()
    cloud.account = 'lea'
    Object.defineProperty(cloud, 'answer', {
      get: () => {
        cloud.account = 'cleo'
        return YES
      }
    })
    owners.settle()
    await vi.waitFor(() => expect(owners.of(id)?.taken).toBe(true))
    owners.settle()
    expect([holder(), rests(), closeOldOwner.mock.calls.length]).toEqual(['lea', true, 0])
  })

  // The cloud would keep the bot and its rules for both, and refuse the hand-over.
  it('is not named to the cloud as the new account’s before', async () => {
    vi.stubEnv('ORCA_CLOUD_API_URL', 'http://127.0.0.1:9')
    vi.stubEnv('ORCA_CLOUD_CLIENT_ID', 'test')
    const { id, store } = await office()
    const automation = store.createAutomation({
      name: 'Each pull request',
      prompt: 'Look',
      agentId: 'claude',
      bot: { botId: id, runsIn: 'new', resultsTo: 'none' },
      projectId: '',
      workspaceMode: 'existing',
      timezone: 'UTC',
      rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0',
      dtstart: 1_700_000_000_000
    })
    store.updateAutomation(automation.id, {
      on: [{ id: 'rule', source: 'github', event: 'pr_opened' }]
    })
    expect(store.parts.automations.leavesWithBot(automation)).toBe(true)
    const connector = createConnectorCloud({
      runtime: new OrcaRuntimeService(store),
      store,
      userDataPath: root,
      kind: 'desktop',
      isFenced: () => false,
      gitHubInstallations: new ConnectorGitHubInstallations({
        account: () => null,
        fetchState: () => new Promise(() => {})
      }),
      webhooks: {
        receive: vi.fn(),
        notice: vi.fn(),
        helloAnswered: vi.fn(),
        pausing: () => false,
        onConfirmed: vi.fn()
      },
      google: new ConnectorBotGoogle({ bots: () => [], accounts: () => null })
    })!
    const { machine }: ConnectorCloudOptions = Reflect.get(connector, 'options')
    expect([machine.bots(), machine.triggers?.()]).toEqual([[], []])
    store.parts.bots.saveBotOfferRow('botOldOwner', id)
    expect([machine.bots().length, machine.triggers?.().length]).toEqual([1, 1])
  })

  it('lets its new owner sign in, and is its old owner’s again when that sign-in fails', async () => {
    const here = start()
    const { id } = await here.bots.create({ name: 'Scout', agent: 'claude' })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only whose the link is counts here.
    await here.bots.update(id, () => ({ github: { installationId: '1', login: 'acme' } }) as never)
    const links = botAccountSwitchBlocker({
      bots: () => here.bots,
      profileId: () => ensureActiveOrcaProfile(root).profile.id
    })
    const refusal = () => links.refusal('lea', 'maya')
    expect(refusal()).toContain('Scout')
    const cancel = new AbortController()
    const seen: unknown[] = []
    const begin = async (...old: Parameters<NonNullable<typeof links.takeOver>['begin']>) => {
      const undo = await links.takeOver!.begin(...old)
      seen.push(here.bots.oldOwners.of(id)?.to, refusal())
      cancel.abort()
      return undo
    }
    const service = new OrcaAccountService({
      openBrowser: async () => {},
      userDataPath: () => root,
      accountBoundLinks: { ...links, takeOver: { ...links.takeOver!, begin } }
    })
    const cloud = { userId: 'lea', cloudProfileId: 'cp-lea', email: 'lea@acme.test', linkedAt: 1 }
    const session = {
      accessToken: 'access',
      refreshToken: 'refresh',
      expiresAt: 4_000_000_000_000,
      organizations: [],
      capabilities: { flags: {}, refreshedAt: 1 },
      cloud
    }
    vi.stubGlobal('fetch', async () => Response.json(session))
    const origin = 'https://login.example.test'
    const config = {
      apiBaseUrl: origin,
      sessionEndpoint: `${origin}/session`,
      logoutEndpoint: `${origin}/out`
    }
    const code = {
      code: 'c',
      codeVerifier: 'v',
      nonce: 'n',
      redirectUri: 'http://127.0.0.1:1',
      state: 's'
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the exchange reads only these.
    const reached = config as never
    const guards = { signal: cancel.signal }
    const signedIn = service.signInWithCode(reached, code, guards, 'org_acme')
    await expect(signedIn).resolves.toMatchObject({ status: 'cancelled' })
    expect(seen).toEqual(['lea', null])
    expect(here.bots.oldOwners.of(id)).toBeUndefined()
    expect(refusal()).toContain('Scout')
  })

  it('is for nobody else than who said they take it, before the cloud gave it and after', async () => {
    const { id, cloud, owners, again, holder, rests, closeOldOwner } = await office()
    cloud.account = 'ben'
    owners.settle()
    await vi.waitFor(() => expect(again).toHaveLength(0))
    // Nor does another yes change whose it is.
    await owners.begin({ ...MAYA, accountId: 'ben', to: 'cleo' })
    expect([cloud.asked.length, owners.of(id)?.accountId, rests()]).toEqual([0, 'maya', true])
    cloud.account = 'lea'
    cloud.answer = YES
    closeOldOwner.mockImplementationOnce(async () => {
      throw new Error('offline')
    })
    owners.settle()
    await vi.waitFor(() => expect(again).toHaveLength(1))
    expect([holder(), owners.of(id)?.taken]).toEqual(['lea', true])
    for (const account of ['ben', 'maya']) {
      cloud.account = account
      owners.settle()
      again.splice(0).forEach((ask) => ask())
      await owners.begin({ ...MAYA, to: account })
      expect([rests(), closeOldOwner.mock.calls.length]).toEqual([true, 1])
    }
    cloud.account = 'lea'
    owners.settle()
    await vi.waitFor(() => expect(rests()).toBe(false))
    expect(closeOldOwner).toHaveBeenCalledTimes(2)
  })

  it('stays at rest for its old owner while nobody knows whether the cloud gave it', async () => {
    const { id, cloud, owners, again, holder, rests } = await office()
    cloud.account = 'lea'
    cloud.answer = no(null, null)
    owners.settle()
    await vi.waitFor(() => expect(again).toHaveLength(1))
    cloud.account = 'maya'
    // After a restart too.
    const next = start()
    next.cloud.account = 'maya'
    next.owners.settle()
    await next.owners.begin(MAYA)
    await next.owners.begin({ ...MAYA, accountId: 'ben', to: 'cleo' })
    expect([next.owners.of(id)?.moveId, rests(next)]).toEqual([owners.of(id)?.moveId, true])
    expect(next.store.parts.bots.hasCutMove()).toBe(true)
    cloud.account = 'lea'
    cloud.answer = YES
    again.shift()!()
    await vi.waitFor(() => expect(rests()).toBe(false))
    expect([holder(), new Set(cloud.asked.map(([path]) => path)).size]).toEqual(['lea', 1])
  })

  it('goes on resting when a change can’t be saved, and tries that again', async () => {
    const { id, store, cloud, owners, again, holder, rests } = await office()
    cloud.account = 'lea'
    cloud.answer = YES
    const flush = store.flushPendingOrThrowAsync.bind(store)
    const saves = vi.spyOn(store, 'flushPendingOrThrowAsync')
    const failing = (at: number) => {
      let saved = 0
      saves.mockImplementation(async (...args) => {
        saved += 1
        if (saved === at) {
          throw new Error('disk is full')
        }
        return await flush(...args)
      })
    }
    // That the cloud gave it, then that it goes to work.
    for (const [at, owner] of [
      [3, 'maya'],
      [2, 'lea']
    ] as const) {
      failing(at)
      again.splice(0).forEach((ask) => ask())
      if (at === 3) {
        owners.settle()
      }
      await vi.waitFor(() => expect(again).toHaveLength(1))
      expect([holder(), rests(), owners.of(id) !== undefined]).toEqual([owner, true, true])
    }
    saves.mockRestore()
    again.shift()!()
    await vi.waitFor(() => expect(rests()).toBe(false))
    expect(holder()).toBe('lea')
  })
})
