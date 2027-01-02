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
import { BotToolSignOutError } from '../tools/bot-tools-removal'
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
    sharing: boolean
  } = { account: 'maya', answer: no(409, 'not_yet'), asked: [], sharing: true }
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
  const closeOldOwner = vi.fn<NonNullable<BotControllerDependencies['closeOldOwner']>>(
    async () => {}
  )
  const selectTeam = vi.fn<(orgId: string) => Promise<void>>(async () => {})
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
    closeOldOwner,
    selectTeam,
    sharingOn: () => cloud.sharing
  }
  const bots = new BotController(deps)
  // Asking again waits until the test says so.
  const again: (() => void)[] = []
  const owners = botOldOwners(
    () => deps,
    (work) => work(store),
    () => new Promise((done) => again.push(done))
  )
  return { store, bots, owners, cloud, again, closeOldOwner, selectTeam }
}

/** Once what the steps before have begun is done. */
const here = async (owners: ReturnType<typeof start>['owners']) => {
  owners.settle()
  for (let tick = 0; tick < 5; tick += 1) {
    await new Promise((done) => setTimeout(done, 0))
  }
}

async function office() {
  const here = start()
  const { id } = await here.bots.create({ name: 'Scout', agent: 'claude' })
  const github = { installationId: '1', login: 'acme' }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only whose the link is counts here.
  await here.bots.update(id, () => ({ github }) as never)
  const holder = () => Reflect.get(here.store.getBots()[0]?.github ?? {}, 'ownerUserId')
  expect(holder()).toBe('maya')
  const signedIn = await here.owners.begin(MAYA, [id])
  /** Somebody else is signed in now. */
  const signIn = async (account = 'lea') => {
    here.cloud.account = account
    await signedIn(true)
  }
  const rests = (on = here) => on.bots.departures.leaving().has(id)
  return { ...here, id, holder, rests, signIn }
}

// A bot that works as its old owner for somebody else, or for two people at once.
describe('a bot that gets a new owner on the same computer', () => {
  it('rests until the cloud has given it and what was open for the old owner is closed', async () => {
    const { id, cloud, owners, again, holder, rests, closeOldOwner, store, bots, signIn } =
      await office()
    await signIn()
    await vi.waitFor(() => expect(again).toHaveLength(1))
    const { moveId } = owners.of(id)!
    const asked = [
      `/v1/connector/bots/${id}/take-overs/${moveId}`,
      { v: 1, orgId: 'org_acme', ownerId: 'maya' }
    ]
    expect([cloud.asked, holder(), rests()]).toEqual([[asked], 'maya', true])
    expect([bots.listing().bots[0]?.belongsTo, closeOldOwner.mock.calls]).toEqual(['Maya Lind', []])

    cloud.answer = YES
    let close = () => {}
    closeOldOwner.mockImplementationOnce(() => new Promise<void>((done) => (close = done)))
    again.shift()!()
    await vi.waitFor(() => expect(closeOldOwner).toHaveBeenCalledOnce())
    expect([rests(), holder(), owners.of(id)?.phase]).toEqual([true, 'lea', 'given'])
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
    const { id, cloud, owners, again, closeOldOwner, store, signIn } = await office()
    cloud.answer = YES
    closeOldOwner.mockRejectedValue(new BotToolSignOutError('notes'))
    await signIn()
    await vi.waitFor(() => expect(again).toHaveLength(1))
    expect([owners.nameOf(id), owners.heldBy(id)]).toEqual(['', 'notes'])
    await store.flushPendingOrThrowAsync()
    await closeTestStores()

    const next = start()
    next.cloud.account = 'lea'
    expect(next.bots.departures.leaving()).toEqual(new Set([id]))
    next.owners.settle()
    await vi.waitFor(() => expect(next.bots.departures.leaving().size).toBe(0))
    expect([next.cloud.asked, next.closeOldOwner.mock.calls.length]).toEqual([[], 1])
  })

  // Given later, a refused bot would change hands without anybody saying so again.
  it.each([
    no(403, 'owner_on_team'),
    no(400, 'invalid_request'),
    // A server from before this.
    no(404, null)
  ])('stays its old owner’s after %o, and is at work again once they are back', async (answer) => {
    const { id, cloud, owners, holder, rests, signIn } = await office()
    cloud.answer = answer
    await signIn()
    await vi.waitFor(() => expect(owners.of(id)?.phase).toBe('rests'))
    cloud.answer = YES
    owners.settle()
    cloud.account = 'maya'
    owners.settle()
    await vi.waitFor(() => expect(rests()).toBe(false))
    expect([holder(), cloud.asked.length]).toEqual(['maya', 1])
  })

  it('only rests if the page did not name it', async () => {
    const here = start()
    const { id } = await here.bots.create({ name: 'Diary', agent: 'claude' })
    const signedIn = await here.owners.begin(MAYA, ['another'])
    here.cloud.account = 'lea'
    await signedIn(true)
    await vi.waitFor(() => expect(here.owners.of(id)?.phase).toBe('rests'))
    expect(here.cloud.asked).toEqual([])
  })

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
      const over = await links.takeOver!.begin(...old)
      seen.push(here.bots.oldOwners.of(id)?.to, refusal())
      cancel.abort()
      return over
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
      cloud,
      takeOver: { ownerId: 'maya', owner: 'Maya Lind', orgId: 'org_acme', botIds: [id] }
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
    const signedIn = service.signInWithCode(reached, code, guards)
    await expect(signedIn).resolves.toMatchObject({ status: 'cancelled' })
    expect(seen).toEqual(['lea', null])
    expect(here.bots.oldOwners.of(id)).toBeUndefined()
    expect(refusal()).toContain('Scout')
  })

  // A refresh of the old owner's sign-in comes at any time, and a cut too.
  it('outlives what happens during its sign-in, and no yes outlives a sign-in that never was', async () => {
    const here = start()
    const { id } = await here.bots.create({ name: 'Scout', agent: 'claude' })
    await here.owners.begin(MAYA, [id])
    here.owners.settle()
    await here.store.flushPendingOrThrowAsync()
    expect(here.owners.of(id)?.phase).toBe('said')
    await closeTestStores()

    const next = start()
    next.owners.settle()
    await vi.waitFor(() => expect(next.owners.of(id)).toBeUndefined())
    next.cloud.account = 'lea'
    next.owners.settle()
    expect(next.cloud.asked).toEqual([])
  })

  it('is for nobody else than who said they take it, before the cloud gave it and after', async () => {
    const { id, cloud, owners, again, holder, rests, closeOldOwner, signIn } = await office()
    cloud.answer = no(null, null)
    await signIn()
    await vi.waitFor(() => expect(again).toHaveLength(1))
    for (const account of ['ben', 'maya', null]) {
      cloud.account = account
      again.splice(0).forEach((ask) => ask())
      // Nor does another yes change whose it is.
      await (
        await owners.begin({ ...MAYA, to: 'cleo' }, [id])
      )(false)
      expect([cloud.asked.length, owners.of(id)?.to, rests()]).toEqual([1, 'lea', true])
    }
    // Somebody else signs in as what was open is being closed.
    cloud.answer = YES
    let close = () => {}
    closeOldOwner.mockImplementationOnce(() => new Promise<void>((done) => (close = done)))
    cloud.account = 'lea'
    owners.settle()
    await vi.waitFor(() => expect(closeOldOwner).toHaveBeenCalledOnce())
    cloud.account = 'cleo'
    owners.settle()
    close()
    cloud.account = 'maya'
    owners.settle()
    await here(owners)
    expect([holder(), rests()]).toEqual(['lea', true])
    cloud.account = 'lea'
    owners.settle()
    await vi.waitFor(() => expect(rests()).toBe(false))
    expect([
      closeOldOwner.mock.calls.length,
      new Set(cloud.asked.map(([path]) => path)).size
    ]).toEqual([2, 1])
  })

  it('is never at work for a third account, and its old owner’s only while it surely is theirs', async () => {
    const { id, cloud, owners, again, rests, signIn, selectTeam } = await office()
    await signIn()
    await vi.waitFor(() => expect(again).toHaveLength(1))
    // The cloud said `not_yet`.
    expect(owners.of(id)?.phase).toBe('said')
    // Lea signs out, and can come back to what Lea said yes to.
    cloud.account = null
    expect([undefined, 'lea', 'ben'].map((next) => owners.letsIn(id, next))).toEqual([
      true,
      true,
      false
    ])
    const over = async (account: string, to: string) => {
      cloud.account = account
      const signedIn = await owners.begin({ ...MAYA, to }, [id])
      await signedIn(false)
      await here(owners)
    }
    await over('ben', 'cleo')
    expect([rests(), owners.of(id)?.to]).toEqual([true, 'lea'])

    // It gave it and nobody heard; what it says before it looks for that settles nothing.
    cloud.answer = no(null, null)
    cloud.account = 'lea'
    owners.settle()
    await vi.waitFor(() => expect(owners.of(id)?.phase).toBe('asked'))
    for (const error of ['team_not_active', 'not_found', 'invalid_request']) {
      cloud.answer = no(403, error)
      cloud.account = 'lea'
      const asked = cloud.asked.length
      owners.settle()
      await vi.waitFor(() => expect(cloud.asked.length).toBeGreaterThan(asked))
      cloud.account = 'maya'
      await here(owners)
      expect([rests(), owners.of(id)?.phase]).toEqual([true, 'asked'])
    }
    // Else it would say so for good.
    expect(selectTeam.mock.calls).toEqual([['org_acme']])
    // This it says after.
    cloud.answer = no(409, 'not_offered')
    cloud.account = 'lea'
    owners.settle()
    await vi.waitFor(() => expect(owners.of(id)?.phase).toBe('rests'))
    await over('ben', 'cleo')
    expect([rests(), owners.of(id)?.to]).toEqual([true, 'lea'])
    cloud.account = 'maya'
    owners.settle()
    await vi.waitFor(() => expect(rests()).toBe(false))
  })

  it('goes on resting when a change can’t be saved, and tries that again', async () => {
    const { id, store, cloud, owners, again, holder, rests, signIn } = await office()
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
    // That the cloud gave it, after that it is asked; then that it goes to work.
    failing(2)
    await signIn()
    await vi.waitFor(() => expect(again).toHaveLength(1))
    expect([holder(), rests(), owners.of(id)?.phase]).toEqual(['maya', true, 'asked'])
    failing(2)
    again.shift()!()
    await vi.waitFor(() => expect(again).toHaveLength(1))
    expect([holder(), rests(), owners.of(id)?.phase]).toEqual(['lea', true, 'given'])
    saves.mockRestore()
    again.shift()!()
    await vi.waitFor(() => expect(rests()).toBe(false))
  })

  // Else the next sign-in of that person gets bots they said no to.
  it('counts no yes of a cancelled sign-in, also while that can’t be saved', async () => {
    const { bots, owners, store, cloud, again } = start()
    const ids: string[] = []
    for (const name of ['Scout', 'Ledger']) {
      ids.push((await bots.create({ name, agent: 'claude' })).id)
    }
    const over = await owners.begin(MAYA, ids)
    const saves = vi.spyOn(store, 'flushPendingOrThrowAsync').mockRejectedValue(new Error('full'))
    await over(false)
    await vi.waitFor(() => expect(again).toHaveLength(2))
    expect(
      ids.map((id) => [owners.of(id)?.to, owners.letsIn(id), owners.letsIn(id, 'lea')])
    ).toEqual(ids.map(() => ['lea', false, false]))
    cloud.account = 'lea'
    saves.mockRestore()
    again.splice(0).forEach((ask) => ask())
    const phases = () => ids.map((id) => owners.of(id)?.phase)
    await vi.waitFor(() => expect(phases()).toEqual(['rests', 'rests']))
    expect(cloud.asked).toEqual([])
    cloud.account = 'maya'
    owners.settle()
    await vi.waitFor(() => expect(phases()).toEqual([undefined, undefined]))
  })

  it('rests and asks nothing while sharing with teams is off', async () => {
    const { id, cloud, owners, rests, signIn } = await office()
    cloud.sharing = false
    cloud.answer = YES
    await signIn()
    await here(owners)
    expect([cloud.asked, owners.of(id)?.phase, rests()]).toEqual([[], 'said', true])
    cloud.sharing = true
    owners.settle()
    await vi.waitFor(() => expect(rests()).toBe(false))
  })
})
