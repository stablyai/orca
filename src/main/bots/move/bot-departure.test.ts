import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BotMoveLeft } from '#shared/bots/move/bot-move'
import { CONNECTOR_ITEM_ASK_CARD_FEATURE } from '#shared/connector-cloud-features'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { ConnectorBotGoogle } from '../../connector-cloud/connector-bot-google'
import type { ConnectorCloud, ConnectorCloudOptions } from '../../connector-cloud/connector-cloud'
import { createConnectorCloud } from '../../connector-cloud/connector-cloud-install'
import { ConnectorGitHubInstallations } from '../../connector-cloud/connector-github-installations'
import type { ConnectorResult } from '../../connector-cloud/connector-cloud-request'
import { initOrcaProfilePaths } from '../../orca-profiles/profile-storage-paths'
import { runForEvent } from '../../automations/automation-trigger-runs'
import { Store } from '../../persistence/loading-store/store'
import { closeTestStores, createSqliteTestStore } from '../../persistence/persistence-test-harness'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { StructuredSessionStartup } from '../../runtime/session-tabs/chat/structured-session-startup'
import { listedBotHomePaths } from '../../workspaces/cleanup/chat-history/deleted-bot-home-paths'
import { collectBotCleanupPreGitContext } from '../../workspaces/cleanup/workspace-cleanup-bot-evidence-collection'
import { readWorktreeBotItemsCleanupHolds } from '../../workspaces/cleanup/scan/workspace-cleanup-bot-item-holds'
import { BotController } from '../core/bot-controller'
import { closeBotsDbStores } from '../db-worker/bots-db-worker-entry'
import { runBotsDbWorkerInProcess } from '../work/bot-work-worker.test-fixture'
import { runtimeBotItemSlackDrain } from '../items/bot-item-question-origin-runtime'
import { botHomeSpellings, localBotHomeFilesystem } from '../workspaces/bot-home'
import { botDepartures } from './bot-departure'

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
    /** It heard from this computer, and so knows its bots. */
    heard: boolean
  } = { state: 'none', away: false, account: 'ada', heard: false }
  const call = async (
    _path: string,
    body: { step?: string } | undefined
  ): Promise<ConnectorResult<unknown>> => {
    if (cloud.away) {
      return { ok: false, status: null, error: null, retryAfterMs: null }
    }
    if (cloud.refusal) {
      return { ok: false, retryAfterMs: null, ...cloud.refusal }
    }
    if (body?.step === undefined && cloud.state === 'none') {
      return { ok: false, status: 404, error: 'unknown_move', retryAfterMs: null }
    }
    if (body?.step === 'open' && !cloud.heard) {
      return { ok: false, status: 409, error: 'bot_not_here', retryAfterMs: null }
    }
    if (body?.step === 'open' && cloud.state === 'none') {
      cloud.state = 'open'
    }
    if (body?.step === 'cancel' && cloud.state !== 'taken') {
      cloud.state = 'cancelled'
    }
    return { ok: true, value: { state: cloud.state, here: false } }
  }
  const withConnection = async (run: () => Promise<unknown>) => {
    cloud.heard = true
    return run()
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a step uses only these three, and its answers are of its schema.
  const reached = { call, withConnection, signedInAccount: () => cloud.account } as unknown as Pick<
    ConnectorCloud,
    'call' | 'signedInAccount' | 'withConnection'
  >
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
  /** How many bots were still being moved each time the rest of the app was told of a change. */
  const told: number[] = []
  const deps = {
    getStore: () => store,
    notifyBotsWritten: () => void told.push(store.parts.bots.getLeavingBots().size),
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
    endDepartedChats: async () => end('arrived'),
    changedInDepartingBot: async (): Promise<BotMoveLeft | null> => ({ files: [], records: [] })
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
    deps,
    told,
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
  targetInstallationId: 'bc7a8696-8465-4f75-b359-2ae9906c08d1',
  account: 'ada'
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
  await here.departures.lock(moveOf(id), 'Mac mini')
  const held = (on = here) => on.store.parts.automations.leavesWithBot(automation)
  return { ...here, id, cloud, held }
}

/** With the other computer's copy whole: it may take the bot. */
async function opened(cloud = fakeCloud()) {
  const first = await locked(cloud)
  expect(await first.departures.open(moveOf(first.id))).toBe('open')
  return first
}

// Two computers working as one bot, or a bot that none of them has.
describe('a bot that moves away', () => {
  it('stays whole in the list, at rest, until the other computer has it', async () => {
    const { departures, id, cloud, held, ended, here, store, bots } = await locked()
    const rests = () => [held(), here(), bots.restingHere(), [...departures.leaving()]]
    expect(rests()).toEqual([true, [id], [], [id]])
    // What a person changes meanwhile is theirs, also when the move is called off.
    await bots.update(id, () => ({ name: 'Scout II' }))
    expect(await departures.open(moveOf(id))).toBe('open')
    expect(rests()).toEqual([true, [id], [], [id]])
    expect(await departures.callOff(moveOf(id))).toBe('here')
    expect([held(), ended, cloud.state]).toEqual([false, ['cancelled'], 'cancelled'])
    expect(store.getBots().map(({ name }) => name)).toEqual(['Scout II'])
    expect([bots.restingHere().length, store.listAutomations().length]).toEqual([1, 1])
  })

  it('keeps the record it had when it went', async () => {
    const { id, cloud, here, store, bots } = await opened()
    const team = { key: 'k', orgId: 'org', teamName: 'Acme', ownerId: 'ada', readAt: 1, people: [] }
    await bots.shareRoles.saveTeams(new Map([[id, team]]))
    const home = () => store.getFolderWorkspaces()[0]!
    const link = {
      source: 'telegram',
      externalId: 'telegram:1:5:dm',
      sessionId: 'chat',
      agent: 'claude',
      paneKey: 'pane',
      createdAt: 1
    } as const
    store.updateFolderWorkspace(home().id, { externalConversations: [link] })
    cloud.state = 'taken'
    // Saved while its going waits for its turn.
    const renamed = bots.update(id, () => ({ name: 'Scout II' }))
    expect(await bots.departures.hear(moveOf(id))).toBe('gone')
    await renamed
    expect([here(), store.listAutomations()]).toEqual([[], []])
    expect(store.getBotsWithHome().map(({ name }) => name)).toEqual(['Scout II'])
    // Else a message would go to its locked chat once it is back.
    expect([home().isArchived, home().externalConversations]).toEqual([true, []])
    // Else it gives the bot back to that team if it ever returns without one.
    expect(bots.shareRoles.teamOf(id)).toBeUndefined()
  })

  // A list that leaves it out too early deletes it at the cloud, with its Slack app.
  it('says what the other computer does not have, and goes also when that is not known', async () => {
    const left = { files: ['MEMORY.md'], records: [] }
    for (const [found, kept] of [
      [left, left],
      [{ files: [], records: [] }, undefined],
      [new Error('unreadable'), null]
    ] as const) {
      const { id, cloud, departures, deps, here } = await opened()
      deps.changedInDepartingBot = async () => {
        // Still whole here, so that what was made for it is found.
        expect(here()).toEqual([id])
        if (found instanceof Error) {
          throw found
        }
        return { files: [...found.files], records: [] }
      }
      cloud.state = 'taken'
      expect(await departures.hear(moveOf(id))).toBe('gone')
      expect([here(), departures.leftBehind(id)]).toEqual([[], kept])
      await closeTestStores()
      rmSync(join(root, 'orca-data.json'), { force: true })
    }
  })

  it('is named to the cloud, with its rules, until the other computer has it', async () => {
    vi.stubEnv('ORCA_CLOUD_API_URL', 'http://127.0.0.1:9')
    vi.stubEnv('ORCA_CLOUD_CLIENT_ID', 'test')
    const { departures, id, cloud, store } = await locked()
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
    expect(await departures.open(moveOf(id))).toBe('open')
    store.parts.bots.saveBotOfferRow('botMark', id, { account: 'ada', mark: 'first' })
    expect([named(), machine.botMarks?.said('ada')]).toEqual([whole, { marks: { [id]: 'first' } }])
    cloud.state = 'taken'
    expect(await departures.hear(moveOf(id))).toBe('gone')
    expect([named(), machine.botMarks?.said('ada')]).toEqual([[[], []], {}])
  })

  // A clean-up of what deleted bots left would take its files and its workspace.
  it('keeps its home after the other computer has it', async () => {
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
    await departures.open(moveOf(id))
    await isKept()
    cloud.state = 'taken'
    expect(await departures.hear(moveOf(id))).toBe('gone')
    expect(departures.turnsAway(id)).toBe(true)
    await isKept()
  })

  // A clean-up asks for both before it deletes a worktree that the bot works with.
  it('still holds what its items link once it is gone', async () => {
    vi.stubEnv('HOME', root)
    vi.stubEnv('USERPROFILE', root)
    const { departures, id, cloud, store } = await locked()
    runBotsDbWorkerInProcess()
    const runtime = new OrcaRuntimeService(store)
    await runtime.parts.bots.botItems.store().add(
      {
        ownerBotId: id,
        chatId: 'chat-one',
        source: { kind: 'home', title: null },
        actsForAccounts: [],
        title: 'Look',
        status: 'working',
        links: [{ kind: 'file', ref: 'work/notes.md' }]
      },
      { kind: 'bot', botId: id, chatId: 'chat-one' }
    )
    const [bot] = store.getBots()
    const [home] = await botHomeSpellings(bot!)
    const path = join(home!, 'work')
    const repo = { id: 'r', path: root, displayName: 'r', badgeColor: '', addedAt: 0 }
    const holds = async () => {
      const context = await collectBotCleanupPreGitContext({
        store,
        runtime,
        summaries: [],
        anyRuleEnabled: false
      })
      const items = await readWorktreeBotItemsCleanupHolds({
        store,
        runtime,
        prCache: {},
        worktrees: [{ worktreeId: 'r::work', repoId: 'r', branch: 'work', path }],
        repos: new Map([['r', repo]]),
        orchestrationSnapshot: { status: 'absent' }
      })
      return [
        [...context.botHomeKeys],
        'heldWorktreePaths' in items && [...items.heldWorktreePaths]
      ]
    }
    const before = [[folderWorkspaceKey(bot!.folderWorkspaceId)], [path]]
    expect(await holds()).toEqual(before)
    await departures.open(moveOf(id))
    cloud.state = 'taken'
    expect(await departures.hear(moveOf(id))).toBe('gone')
    expect(await holds()).toEqual(before)
  })

  // Its items are the other computer's now: a change here would never get there.
  it('has no item that can be changed once it is gone', async () => {
    const { departures, id, cloud, store, bots } = await locked()
    const other = await bots.create({ name: 'Robin', agent: 'claude' })
    runBotsDbWorkerInProcess()
    const items = new OrcaRuntimeService(store).parts.bots.botItems.store()
    const made = async (botId: string) =>
      items.add(
        {
          ownerBotId: botId,
          chatId: 'chat-one',
          source: { kind: 'home', title: null },
          actsForAccounts: [],
          title: 'Look',
          status: 'working',
          links: []
        },
        { kind: 'bot', botId, chatId: 'chat-one' }
      )
    const [its, others] = [await made(id), await made(other.id)]
    const close = (...uids: string[]) => items.ownerStatus({ uids, to: 'done' }, { kind: 'owner' })
    await departures.open(moveOf(id))
    await items.ownerComment(its.uid, 'Hurry', { kind: 'owner' })
    cloud.state = 'taken'
    expect(await departures.hear(moveOf(id))).toBe('gone')
    await expect(close(its.uid)).rejects.toThrow('another computer')
    await expect(close(others.uid, its.uid)).rejects.toThrow('another computer')
    expect((await items.get(its.uid))?.status).toBe('working')
    // Neither is one given to it, also not when it went while a write was on its way.
    await expect(made(id)).rejects.toThrow('another computer')
    const give = () =>
      items.reassign(others.uid, { kind: 'bot', botId: id, name: null }, { kind: 'owner' })
    await expect(give()).rejects.toThrow('another computer')
    expect((await items.get(others.uid))?.ownerBotId).toBe(other.id)
    await close(others.uid)
    expect((await items.get(others.uid))?.status).toBe('done')
  })

  // Its open card is the other computer's: a word from here would close it there.
  it('has no question card that is changed from here once it is gone', async () => {
    const { departures, id, cloud, store } = await locked()
    runBotsDbWorkerInProcess()
    const runtime = new OrcaRuntimeService(store)
    const items = runtime.parts.bots.botItems.store()
    const actor = { kind: 'bot', botId: id, chatId: 'chat-one' } as const
    const thread = { source: 'slack', externalId: 'T1:C1:1700.1:U1' } as const
    const { uid } = await items.add(
      {
        ownerBotId: id,
        chatId: 'chat-one',
        source: { kind: 'thread', title: '#eng' },
        actsForAccounts: [],
        title: 'Look',
        status: 'working',
        links: [],
        startedIn: 'https://app.slack.com/client/T1/C1/thread/C1-1700.1',
        slackOrigin: {
          ...thread,
          accountId: 'ada',
          hostId: 'here',
          botId: id,
          rootChatId: 'chat-one'
        }
      },
      actor
    )
    const said: string[] = []
    const drain = runtimeBotItemSlackDrain(runtime, {
      accountId: () => 'ada',
      knownAccountId: () => 'ada',
      hostId: () => 'here',
      cloudFeatures: () => new Set([CONNECTOR_ITEM_ASK_CARD_FEATURE]),
      linkOfChat: async () => ({ ...thread, bot: { kind: 'bot', botId: id } }),
      replyPending: () => false,
      note: async () => void said.push('note'),
      sync: async ({ state, cycle, revision }) => {
        said.push(state)
        return { ok: true, value: { status: 'posted', cycle, revision } }
      }
    })
    await items.set(uid, { status: 'needs_you', comment: 'Blue or red?' }, actor)
    drain.nudge()
    await vi.waitFor(() => expect(said).toEqual(['open']))
    await vi.waitFor(async () =>
      expect((await items.slackIntentsForItem(uid))[0]?.ackedRevision).toBe(1)
    )
    await departures.open(moveOf(id))
    cloud.state = 'taken'
    expect(await departures.hear(moveOf(id))).toBe('gone')
    await drain.startRecovery()
    drain.refreshOpenCards()
    await vi.waitFor(() => expect(Reflect.get(drain, 'loop')).toBeNull())
    expect(said).toEqual(['open'])
    drain.dispose()
  })

  // A chat locked after the last look for locks could never be written to again.
  it('locks no chat any more once it is called off, and waits for the one that is being locked', async () => {
    const { departures, id, ended } = await locked()
    const { moveId } = moveOf(id)
    const saved = Promise.withResolvers<void>()
    const first = departures.lockChat(moveId, async () => {
      await saved.promise
      return ended.push('chat locked')
    })
    const off = departures.callOff(moveOf(id))
    const second = departures.lockChat(moveId, async () => ended.push('too late'))
    await new Promise((done) => setImmediate(done))
    saved.resolve()
    expect([await first, await off, await second]).toEqual([1, 'here', null])
    expect(ended).toEqual(['chat locked', 'cancelled'])
    expect(await departures.lockChat(moveId, async () => ended.push('too late'))).toBeNull()
  })

  it('opens no move for a bot that was deleted while it was locked', async () => {
    const { departures, bots, id, cloud, store } = await locked()
    await bots.delete({ botId: id, deleteFolder: true })
    await expect(departures.open(moveOf(id))).rejects.toThrow('bot_move_changed')
    expect([cloud.state, store.parts.bots.getBotDepartures()]).toEqual(['none', []])
  })

  it('is where it was when a step does not reach the disk', async () => {
    const { departures, id, cloud, here, store, again } = await opened()
    cloud.state = 'taken'
    const failing = () =>
      vi.spyOn(store, 'flushPendingOrThrowAsync').mockRejectedValueOnce(new Error('disk full'))
    failing()
    await expect(departures.hear(moveOf(id))).rejects.toThrow('disk full')
    expect([here(), [...departures.leaving()], store.listAutomations().length]).toEqual([
      [id],
      [id],
      1
    ])
    // Archived, it would be a bot whose home nobody can open.
    const isArchived = () => store.getFolderWorkspaces().map((folder) => folder.isArchived)
    expect([isArchived(), departures.movedHomes()]).toEqual([[false], []])
    failing()
    const off = departures.callOff(moveOf(id))
    await vi.waitFor(() => expect(again).toHaveLength(1))
    again.shift()!()
    expect([await off, here(), isArchived()]).toEqual(['gone', [], [true]])
    expect(departures.movedHomes()).toEqual(store.getFolderWorkspaces().map(({ id }) => id))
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
    const first = await locked()
    first.cloud.away = lost
    if (opens) {
      expect(await first.departures.open(moveOf(first.id))).toBe(lost ? null : 'open')
    }
    if (taken) {
      first.cloud.state = 'taken'
    }
    await closeTestStores()
    const second = start(first.cloud)
    first.cloud.away = false
    expect([second.here(), second.bots.restingHere()]).toEqual([[first.id], []])
    expect(second.store.parts.bots.hasCutMove()).toBe(true)
    second.departures.resume()
    await vi.waitFor(() => expect(second.departures.leaving().size).toBe(0))
    const isHere = ends === 'here'
    await vi.waitFor(() => expect(second.store.parts.bots.hasCutMove()).toBe(false))
    expect([second.here(), second.store.listAutomations().length]).toEqual(
      isHere ? [[first.id], 1] : [[], 0]
    )
    if (!isHere) {
      // What is left to close here is closed at the next start too.
      const row = second.store.parts.bots.getBotOfferRow('botDeparture', first.id)!
      second.store.parts.bots.saveBotOfferRow('botDeparture', first.id, {
        ...row,
        chatsEnded: undefined
      })
      expect(second.store.parts.bots.hasCutMove()).toBe(true)
    }
    await closeTestStores()
    const third = start(first.cloud)
    expect(third.here()).toEqual(isHere ? [first.id] : [])
    expect(third.store.getBotsWithHome().map(({ name }) => name)).toEqual(['Scout'])
  })

  // The chat host calls a cut move off, and starts by itself only where a chat was saved.
  it.each([true, false])(
    'is called off after a restart without any chat (cut move: %s)',
    async (cut) => {
      const { store, id, departures } = await locked()
      if (!cut) {
        await departures.callOff(moveOf(id))
      }
      const ensureSessionHost = vi.fn(async () => {})
      const startup = new StructuredSessionStartup({
        ensureSessionHost,
        refreshPtyRecords: async () => {},
        continueAfterRestoration: (restoration) => restoration,
        restoreTabs: async () => {},
        hasCutBotMove: () => store.parts.bots.hasCutMove()
      })
      startup.useOpen({ legacySessionTabIds: [], opened: Promise.resolve(false) })
      await startup.prepare()
      expect(ensureSessionHost).toHaveBeenCalledTimes(cut ? 1 : 0)
    }
  )

  // Locked again before the message came back, the bot would turn it away for ever.
  it('ends the move for a message, and is not locked again before that came back', async () => {
    const { departures, id, here, bots } = await locked()
    await departures.open(moveOf(id))
    expect(departures.turnsAway(id)).toBe(true)
    await vi.waitFor(() => expect(bots.restingHere()).toHaveLength(1))
    expect([here(), departures.turnsAway(id)]).toEqual([[id], false])
    const next = { ...moveOf(id), moveId: '0d5f1c52-0f6c-4b53-9d55-0a7be8a4cf02' }
    await expect(departures.lock(next, 'Mac mini')).rejects.toThrow('bot_move_busy')
    const later = Date.now() + 61_000
    vi.spyOn(Date, 'now').mockReturnValue(later)
    await expect(departures.lock(next, 'Mac mini')).rejects.not.toThrow('bot_move_busy')
  })

  // The run would go on here while the bot and its history are copied.
  it('starts nothing for an event whose cloud answered only once the bot was locked', async () => {
    const { departures, id, store } = await locked()
    await departures.callOff(moveOf(id))
    const [saved] = store.listAutomations()
    const automation = store.updateAutomation(saved!.id, {
      on: [{ id: 'rule', source: 'github', event: 'pr_opened' }]
    })
    const createRun = vi.fn()
    const dispatch = vi.fn()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: an event that nothing refuses uses only these
    const context = {
      store,
      runs: { createRun },
      inLane: (_id: string, run: () => Promise<unknown>) => run(),
      resolveTarget: () => ({}),
      describeRefusal: async () => null,
      dispatch
    } as unknown as Parameters<typeof runForEvent>[0]
    const event = {
      triggerId: 'rule',
      source: 'github',
      event: 'pr_opened',
      key: 'one',
      occurredAt: Date.now()
    } as const
    const start = (meanwhile: () => Promise<void>) =>
      runForEvent(context, automation.id, event, {
        reserve: async () => {
          await meanwhile()
          return { event, runId: 'run' }
        },
        created: () => {}
      })
    const next = { ...moveOf(id), moveId: '0d5f1c52-0f6c-4b53-9d55-0a7be8a4cf02' }
    await expect(start(() => departures.lock(next, 'Mac mini'))).rejects.toThrow('being moved')
    expect(createRun).not.toHaveBeenCalled()
    await departures.callOff(next)
    await start(async () => {})
    expect(createRun).toHaveBeenCalledOnce()
  })

  // The stream of the earlier lock may close only now.
  it('is not called off by what an earlier move still does', async () => {
    const { departures, id, held, cloud } = await locked()
    const next = { ...moveOf(id), moveId: '0d5f1c52-0f6c-4b53-9d55-0a7be8a4cf02' }
    expect(await departures.callOff(moveOf(id))).toBe('here')
    await departures.lock(next, 'Mac mini')
    expect(await departures.callOff(moveOf(id))).toBe('here')
    expect(await departures.open(moveOf(id))).toBe('here')
    expect([held(), cloud.state]).toEqual([true, 'none'])
    expect(await departures.open(next)).toBe('open')
  })

  // On a computer without a connector, the connection to the cloud is there only for the move.
  it('tells when a move is over, also when the bot stays or was deleted', async () => {
    const { departures, id, told, bots, cloud } = await opened()
    told.length = 0
    expect(await departures.callOff(moveOf(id))).toBe('here')
    expect(told).toEqual([0])
    cloud.state = 'none'
    const next = { ...moveOf(id), moveId: '0d5f1c52-0f6c-4b53-9d55-0a7be8a4cf02' }
    await departures.lock(next, 'Mac mini')
    await bots.delete({ botId: id, deleteFolder: true })
    await expect(departures.open(next)).rejects.toThrow('bot_move_changed')
    expect(told.at(-1)).toBe(0)
  })

  // Opened under the wrong account, nobody could call it off any more.
  it('is not opened for an account that signed in while it waited for the connection', async () => {
    const { departures, id, cloud, held } = await locked()
    const { withConnection } = cloud.reached
    vi.spyOn(cloud.reached, 'withConnection').mockImplementation(async (run) => {
      cloud.account = 'grace'
      return withConnection(run)
    })
    expect(await departures.open(moveOf(id))).toBeNull()
    expect([cloud.state, held()]).toEqual(['none', true])
    expect(await departures.callOff(moveOf(id))).toBe('here')
  })

  it('stays at rest until the cloud itself says that the move is off', async () => {
    const { departures, id, cloud, ended, here, again, bots } = await locked()
    await departures.open(moveOf(id))
    const off = departures.callOff(moveOf(id))
    const asked = async () => {
      await vi.waitFor(() => expect(again).toHaveLength(1))
      expect([bots.restingHere(), ended, cloud.state]).toEqual([[], [], 'open'])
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
    const next = { ...moveOf(id), moveId: '0d5f1c52-0f6c-4b53-9d55-0a7be8a4cf02' }
    await departures.lock(next, 'Mac mini')
    cloud.refusal = { status: 404, error: 'unknown_move' }
    expect(await departures.open(next)).toEqual({ refused: 'unknown_move' })
    expect(await departures.callOff(next)).toBe('here')
    expect(here()).toEqual([id])
  })

  it('is never locked where no cloud could open the move or call it off', async () => {
    const here = start(fakeCloud())
    const { id } = await here.bots.create({ name: 'Scout', agent: 'claude' })
    const { cloud } = here
    cloud.refusal = { status: 404, error: null }
    await expect(here.departures.lock(moveOf(id), 'Mac mini')).rejects.toThrow(
      'bot_move_unreachable'
    )
    cloud.refusal = undefined
    for (const account of [null, 'grace']) {
      cloud.account = account
      await expect(here.departures.lock(moveOf(id), 'Mac mini')).rejects.toThrow(
        'bot_move_unreachable'
      )
    }
    cloud.account = 'ada'
    await here.departures.lock(moveOf(id), 'Mac mini')
    cloud.account = null
    // Signed out since: not opened, so calling it off needs no cloud.
    expect(await here.departures.open(moveOf(id))).toBeNull()
    expect(await here.departures.callOff(moveOf(id))).toBe('here')
    expect([here.here(), here.ended]).toEqual([[id], ['cancelled']])
  })

  it('ends the locks of the chats at a later start when the first try failed', async () => {
    const first = await locked()
    await first.departures.open(moveOf(first.id))
    first.cloud.state = 'taken'
    first.chats.away = true
    expect(await first.departures.hear(moveOf(first.id))).toBe('gone')
    await closeTestStores()
    const second = start(first.cloud)
    second.departures.resume()
    await vi.waitFor(() => expect(second.ended).toEqual(['arrived']))
    second.departures.resume()
    expect(await second.departures.hear(moveOf(first.id))).toBe('gone')
    expect(second.ended).toEqual(['arrived'])
  })
  it('forgets a move for good when the bot comes back while its chats are being ended', async () => {
    const here = await locked()
    await here.departures.open(moveOf(here.id))
    here.cloud.state = 'taken'
    here.chats.meanwhile = () =>
      here.store.parts.bots.saveBotOfferRow('botDeparture', here.id, undefined)
    expect(await here.departures.hear(moveOf(here.id))).toBe('gone')
    expect(here.ended).toEqual(['arrived'])
    expect(here.store.parts.bots.getBotDepartures()).toEqual([])
  })
})
