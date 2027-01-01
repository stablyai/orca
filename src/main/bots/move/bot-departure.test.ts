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
import { listedBotHomePaths } from '../../workspaces/cleanup/chat-history/deleted-bot-home-paths'
import { resolveItem } from '../../runtime/rpc/methods/bots/items/write-support'
import { BotController } from '../core/bot-controller'
import { closeBotsDbStores } from '../db-worker/bots-db-worker-entry'
import { runBotsDbWorkerInProcess } from '../work/bot-work-worker.test-fixture'
import { localBotHomeFilesystem } from '../workspaces/bot-home'
import { botDepartures } from './bot-departure'
import type { stepBotMove } from './bot-move-server'

let root: string
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'orca-bot-departure-'))
  installFakeAppEnvironment({ getPath: () => root })
  initOrcaProfilePaths()
})
afterEach(async () => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  closeBotsDbStores()
  await closeTestStores()
  rmSync(root, { recursive: true, force: true })
})

/** The cloud's row of one move. `away`: nothing reaches it. */
function fakeCloud() {
  const cloud: {
    state: 'none' | 'open' | 'taken' | 'cancelled'
    away: boolean
    account: string | null
    /** Of the next step. An `error` of null is a cloud from before moves. */
    refusal?: { status: number; error: string | null } | undefined
    /** Before it does a step. */
    heard?: () => void
  } = { state: 'none', away: false, account: 'ada' }
  const call = async (
    _path: string,
    body: { step?: string } | undefined
  ): Promise<ConnectorResult<unknown>> => {
    if (cloud.away) {
      return { ok: false, status: null, error: null, retryAfterMs: null }
    }
    if (body?.step) {
      cloud.heard?.()
    }
    if (cloud.refusal) {
      return { ok: false, retryAfterMs: null, ...cloud.refusal }
    }
    if (body?.step === undefined && cloud.state === 'none') {
      return { ok: false, status: 404, error: 'unknown_move', retryAfterMs: null }
    }
    if (body?.step === 'open' && cloud.state === 'none') {
      cloud.state = 'open'
    }
    if (body?.step === 'cancel' && cloud.state !== 'taken') {
      cloud.state = 'cancelled'
    }
    return { ok: true, value: { state: cloud.state, here: false } }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a step uses only these two, and its answers are of its schema.
  const reached = <Parameters<typeof stepBotMove>[0]>{ call, signedInAccount: () => cloud.account }
  return Object.assign(cloud, { reached })
}

/** This computer, started on what the last run left on disk. */
function start(cloud: ReturnType<typeof fakeCloud>) {
  const store = createSqliteTestStore(Store, { dataFile: join(root, 'orca-data.json') })
  const ended: string[] = []
  const chats: { away: boolean; meanwhile?: () => void } = { away: false }
  const end = (answer: string) => {
    if (chats.away) {
      throw new Error('no chat host yet')
    }
    chats.meanwhile?.()
    ended.push(answer)
  }
  const deps = {
    getStore: () => store,
    notifyBotsWritten: () => {},
    createFolderWorkspace: async (home: Parameters<Store['createFolderWorkspace']>[0]) =>
      store.createFolderWorkspace(home),
    deleteFolderWorkspace: async (id: string) => store.removeFolderWorkspace(id),
    deleteBotAutomations: async () => {},
    botsRoot: () => join(root, 'bots'),
    slackIconsRoot: () => join(root, 'icons'),
    shareRolesFile: () => join(root, 'roles.json'),
    filesystem: { ...localBotHomeFilesystem },
    connectorCloud: () => cloud.reached,
    unlockDepartedChats: async () => end('cancelled'),
    endDepartedChats: async () => end('arrived')
  }
  const bots = new BotController(deps)
  // Asking again waits until the test says so.
  const again: (() => void)[] = []
  const departures = botDepartures(
    () => deps,
    (work) => work(store),
    () => new Promise((done) => again.push(done))
  )
  return {
    store,
    bots,
    departures,
    ended,
    chats,
    cloud,
    again,
    here: () => store.getBots().map(({ id }) => id)
  }
}

const moveOf = (botId: string) => ({
  moveId: '5b0f2f0e-58c5-4d0e-8f3b-7c1f6f8f2a01',
  botId,
  installationId: 'a3726ef1-0613-47a4-831c-ce0764261a9e',
  targetInstallationId: 'bc7a8696-8465-4f75-b359-2ae9906c08d1'
})

async function locked(cloud = fakeCloud()) {
  const here = start(cloud)
  const { id } = await here.bots.create({ name: 'Scout', agent: 'claude' })
  const automation = here.store.createAutomation({
    name: 'Each morning',
    prompt: 'Look',
    agentId: 'claude',
    bot: { botId: id, runsIn: 'new', resultsTo: 'none' },
    projectId: '',
    workspaceMode: 'existing',
    timezone: 'UTC',
    rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0',
    dtstart: 1_700_000_000_000
  })
  await here.departures.lock(moveOf(id))
  const held = (on = here) => on.store.parts.automations.leavesWithBot(automation)
  return { ...here, id, cloud, held }
}

/** Its last copy is made: nobody can change it any more. */
async function hidden(cloud = fakeCloud()) {
  const first = await locked(cloud)
  await first.departures.hide(first.id)
  return first
}
const hiddenIds = (store: Store) => store.parts.bots.getHiddenBots().map(({ id }) => id)

// Two computers working as one bot, or a bot that none of them has.
describe('a bot that moves away', () => {
  it('leaves the list for the last comparison and comes back whole when the move is called off', async () => {
    const { departures, id, held, ended, here, store } = await locked()
    const before = store.getBots()
    expect([held(), here(), [...departures.leaving()]]).toEqual([true, [id], [id]])
    // What can still be changed here is never opened.
    expect(await departures.open(id)).toBeNull()
    await departures.hide(id)
    expect([held(), here(), store.listAutomations(), hiddenIds(store)]).toEqual([
      true,
      [],
      [],
      [id]
    ])
    // Its home and its name stay its own.
    expect(store.getBotsIncludingPending().map(({ name }) => name)).toEqual(['Scout'])
    await expect(departures.hide(id)).rejects.toThrow('bot_move_changed')
    expect(await departures.callOff(id)).toBe('here')
    expect([held(), ended, store.getBots()]).toEqual([false, ['cancelled'], before])
    expect([store.listAutomations().length, hiddenIds(store)]).toEqual([1, []])
  })

  // At a bot's first move the cloud deletes it with its Slack app when a list leaves it out.
  it('is named to the cloud, with its rules, until the other computer has it', async () => {
    vi.stubEnv('ORCA_CLOUD_API_URL', 'http://127.0.0.1:9')
    vi.stubEnv('ORCA_CLOUD_CLIENT_ID', 'test')
    const { departures, id, cloud, here, store } = await locked()
    const rule = { id: 'rule', source: 'github', event: 'pr_opened' } as const
    store.updateAutomation(store.listAutomations()[0]!.id, { on: [rule] })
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
    const named = () => [
      machine.bots().map((bot) => bot.id),
      machine.triggers?.().map(({ botId }) => botId)
    ]
    const whole = [[id], [id]]
    expect(named()).toEqual(whole)
    cloud.heard = () => expect([here(), named()]).toEqual([[], whole])
    await departures.hide(id)
    expect([here(), named()]).toEqual([[], whole])
    expect(await departures.open(id)).toBe('open')
    store.parts.bots.saveBotOfferRow('botMark', id, { account: 'ada', mark: 'first' })
    expect([named(), machine.botMarks?.said('ada')]).toEqual([whole, { marks: { [id]: 'first' } }])
    cloud.state = 'taken'
    expect(await departures.hear(id)).toBe('gone')
    expect([named(), machine.botMarks?.said('ada')]).toEqual([[[], []], {}])
  })

  // A clean-up of what deleted bots left would take its files and its workspace.
  it('keeps its home while it is out of the list, and after the other computer has it', async () => {
    const { departures, id, cloud, store } = await locked()
    const { folderWorkspaceId } = store.getBots()[0]!
    const runtime = new OrcaRuntimeService(store)
    const homes = () => listedBotHomePaths(store, join(root, 'bots'))
    const before = homes()
    expect(before).toHaveLength(1)
    const isKept = async () => {
      expect(homes()).toEqual(before)
      await expect(runtime.deleteFolderWorkspace(folderWorkspaceId)).rejects.toThrow('bot home')
      expect(store.getFolderWorkspaces()).toHaveLength(1)
    }
    await departures.hide(id)
    await isKept()
    await departures.open(id)
    cloud.state = 'taken'
    expect(await departures.hear(id)).toBe('gone')
    await isKept()
  })

  // Its items were packed: a change would stay behind, and be lost.
  it('has no item that can be changed while it is out of the list', async () => {
    const { departures, id, store } = await locked()
    runBotsDbWorkerInProcess()
    const { botItems } = new OrcaRuntimeService(store).parts.bots
    const source = { kind: 'home' as const, title: null }
    const { uid } = await botItems.store().add(
      {
        ownerBotId: id,
        chatId: 'chat-one',
        source,
        actsForAccounts: [],
        title: 'Look',
        status: 'working',
        links: []
      },
      { kind: 'bot', botId: id, chatId: 'chat-one' }
    )
    expect((await resolveItem(botItems.store(), uid)).uid).toBe(uid)
    await departures.hide(id)
    await expect(resolveItem(botItems.store(), uid)).rejects.toThrow('being moved')
    await departures.callOff(id)
    expect((await resolveItem(botItems.store(), uid)).uid).toBe(uid)
  })

  it('is where it was when a step does not reach the disk', async () => {
    const { departures, id, here, store, again } = await locked()
    const failing = () =>
      vi.spyOn(store, 'flushPendingOrThrowAsync').mockRejectedValueOnce(new Error('disk full'))
    const [bot] = store.getBots()
    failing()
    await expect(departures.hide(id)).rejects.toThrow('disk full')
    expect([here(), hiddenIds(store), store.listAutomations().length]).toEqual([[id], [], 1])
    await departures.hide(id)
    await departures.open(id)
    failing()
    // Called off at the cloud, and not yet saved here: it asks again.
    const off = departures.callOff(id)
    await vi.waitFor(() => expect(again).toHaveLength(1))
    expect([here(), hiddenIds(store), store.listAutomations()]).toEqual([[], [id], []])
    again.shift()!()
    expect(await off).toBe('here')
    expect(store.getBots()).toEqual([bot])
  })

  // A restart finds one of these, and the bot must end on exactly one computer.
  it.each([
    { left: 'before the cloud heard of it', opens: false, lost: false, taken: false, ends: 'here' },
    {
      left: 'with the opening lost on its way',
      opens: true,
      lost: true,
      taken: false,
      ends: 'here'
    },
    { left: 'open', opens: true, lost: false, taken: false, ends: 'here' },
    { left: 'taken, and nobody here heard so', opens: true, lost: false, taken: true, ends: 'gone' }
  ])('ends on one computer when Orca restarts $left', async ({ opens, lost, taken, ends }) => {
    const first = await hidden()
    first.cloud.away = lost
    if (opens) {
      expect(await first.departures.open(first.id)).toBe(lost ? null : 'open')
    }
    if (taken) {
      first.cloud.state = 'taken'
    }
    await closeTestStores()
    const second = start(first.cloud)
    first.cloud.away = false
    expect([second.here(), hiddenIds(second.store)]).toEqual([[], [first.id]])
    second.departures.resume()
    expect(await second.departures.callOff(first.id)).toBe(ends)
    const isHere = ends === 'here'
    expect([second.here(), second.store.listAutomations().length, hiddenIds(second.store)]).toEqual(
      [isHere ? [first.id] : [], isHere ? 1 : 0, []]
    )
    await closeTestStores()
    const third = start(first.cloud)
    expect(third.here()).toEqual(isHere ? [first.id] : [])
    expect(third.store.getBotsWithHome().map(({ name }) => name)).toEqual(['Scout'])
  })

  it('stays out of the list until the cloud itself says that the move is off', async () => {
    const { departures, id, cloud, ended, here, again } = await hidden()
    await departures.open(id)
    const off = departures.callOff(id)
    const asked = async () => {
      await vi.waitFor(() => expect(again).toHaveLength(1))
      expect([here(), ended, cloud.state]).toEqual([[], [], 'open'])
    }
    cloud.away = true
    await asked()
    cloud.away = false
    // Another account's cloud knows nothing of the move.
    cloud.account = 'grace'
    again.shift()!()
    await asked()
    cloud.account = 'ada'
    cloud.refusal = { status: 409, error: 'already_moving' }
    again.shift()!()
    await asked()
    cloud.refusal = undefined
    again.shift()!()
    expect(await off).toBe('here')
    expect([here(), ended, cloud.state]).toEqual([[id], ['cancelled'], 'cancelled'])
    // One that can't open it at all never will: the bot isn't away for good.
    cloud.state = 'none'
    await departures.lock({ ...moveOf(id), moveId: '0d5f1c52-0f6c-4b53-9d55-0a7be8a4cf02' })
    await departures.hide(id)
    cloud.refusal = { status: 404, error: 'unknown_move' }
    expect(await departures.open(id)).toEqual({ refused: 'unknown_move' })
    expect(await departures.callOff(id)).toBe('here')
    expect(here()).toEqual([id])
  })

  it('is never locked where no cloud could open the move or call it off', async () => {
    const here = start(fakeCloud())
    const { id } = await here.bots.create({ name: 'Scout', agent: 'claude' })
    const { cloud } = here
    cloud.refusal = { status: 404, error: null }
    await expect(here.departures.lock(moveOf(id))).rejects.toThrow('bot_move_unreachable')
    cloud.refusal = undefined
    cloud.account = null
    await expect(here.departures.lock(moveOf(id))).rejects.toThrow('bot_move_unreachable')
    cloud.account = 'ada'
    await here.departures.lock(moveOf(id))
    await here.departures.hide(id)
    cloud.account = null
    // Signed out since: not opened, so calling it off needs no cloud.
    expect(await here.departures.open(id)).toBeNull()
    expect(await here.departures.callOff(id)).toBe('here')
    expect([here.here(), here.ended]).toEqual([[id], ['cancelled']])
  })

  it('ends the locks of the chats at a later start when the first try failed', async () => {
    const first = await hidden()
    await first.departures.open(first.id)
    first.cloud.state = 'taken'
    first.chats.away = true
    expect(await first.departures.hear(first.id)).toBe('gone')
    await closeTestStores()
    const second = start(first.cloud)
    second.departures.resume()
    await vi.waitFor(() => expect(second.ended).toEqual(['arrived']))
    second.departures.resume()
    expect(await second.departures.hear(first.id)).toBe('gone')
    expect(second.ended).toEqual(['arrived'])
  })
  it('forgets a move for good when the bot comes back while its chats are being ended', async () => {
    const here = await hidden()
    await here.departures.open(here.id)
    here.cloud.state = 'taken'
    here.chats.meanwhile = () =>
      here.store.parts.bots.saveBotOfferRow('botDeparture', here.id, undefined)
    expect(await here.departures.hear(here.id)).toBe('gone')
    expect(here.ended).toEqual(['arrived'])
    expect(here.store.parts.bots.getBotDepartures()).toEqual([])
  })
})
