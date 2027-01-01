import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import type { ConnectorResult } from '../../connector-cloud/connector-cloud-request'
import { callOffMoveOfUsedBot } from '../../runtime/rpc/dispatch/bot-use-during-move'
import { Store } from '../../persistence/loading-store/store'
import { closeTestStores, createSqliteTestStore } from '../../persistence/persistence-test-harness'
import { BotController } from '../core/bot-controller'
import { localBotHomeFilesystem } from '../workspaces/bot-home'
import { botDepartures } from './bot-departure'
import type { stepBotMove } from './bot-move-server'

let root: string
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'orca-bot-departure-'))
  installFakeAppEnvironment({ getPath: () => root })
})
afterEach(async () => {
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
  } = { state: 'none', away: false, account: 'ada' }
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
  const chats = { away: false }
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
    endDepartedChats: async (_move: unknown, answer: string) => {
      if (chats.away) {
        throw new Error('no chat host yet')
      }
      ended.push(answer)
    }
  }
  const bots = new BotController(deps)
  // A use waits two turns; asking again waits until the test says so.
  const again: (() => void)[] = []
  const departures = botDepartures(
    () => deps,
    (work) => work(store),
    (ms) =>
      ms > 5_000
        ? new Promise((done) => setImmediate(() => setImmediate(done)))
        : new Promise((done) => again.push(done))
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

// Two computers working as one bot, or a message that reaches none.
describe('a bot that moves away', () => {
  it('stays when somebody uses it before the move is open, and a due automation waits', async () => {
    const { departures, id, held, ended, here, cloud } = await locked()
    expect([held(), [...departures.leaving()]]).toEqual([true, [id]])
    await departures.free(id, 'agentSession.send')
    expect([held(), ended, here(), cloud.state]).toEqual([false, ['cancelled'], [id], 'none'])
    await departures.free(id, 'agentSession.send')
    expect(ended).toHaveLength(1)
  })

  it('refuses a use while the cloud is away, and takes the next once the cloud has called it off', async () => {
    const { departures, id, cloud, again, ended, here } = await locked()
    expect(await departures.open(id)).toBe('open')
    cloud.away = true
    await expect(departures.free(id, 'agentSession.send')).rejects.toThrow('runtime_unavailable')
    await expect(departures.free(id, 'agentSession.send')).rejects.toThrow('runtime_unavailable')
    expect([ended, [...departures.leaving()], here(), again]).toEqual([
      [],
      [id],
      [id],
      [expect.anything()]
    ])
    cloud.away = false
    again.shift()!()
    await departures.free(id, 'agentSession.send')
    expect([cloud.state, ended, [...departures.leaving()]]).toEqual([
      'cancelled',
      ['cancelled'],
      []
    ])
  })

  it('goes when the other computer took it just before the use, also for the next start', async () => {
    const first = await locked()
    const { departures, id, cloud, here, ended, store } = first
    await departures.open(id)
    cloud.state = 'taken'
    const uses = await Promise.allSettled([
      departures.free(id, 'agentSession.send'),
      departures.free(id, 'agentSession.send')
    ])
    expect(uses.map(({ status }) => status)).toEqual(['rejected', 'rejected'])
    expect([here(), ended, store.listAutomations()]).toEqual([[], ['arrived'], []])
    await closeTestStores()
    const second = start(cloud)
    await expect(second.departures.free(id, 'agentSession.send')).rejects.toThrow('bot_not_found')
    expect([second.here(), second.store.listAutomations()]).toEqual([[], []])
    expect(second.store.parts.bots.getBotOfferRow('botDeparture', id)).toMatchObject({
      state: 'gone',
      bot: { id, name: 'Scout' }
    })
  })

  it('is settled at the next start, whether or not the opening reached the cloud', async () => {
    const first = await locked()
    first.cloud.away = true
    expect(await first.departures.open(first.id)).toBeNull()
    await closeTestStores()
    const second = start(first.cloud)
    first.cloud.away = false
    second.departures.resume()
    expect(await second.departures.callOff(first.id)).toBe('here')
    expect([second.here(), second.ended]).toEqual([[first.id], ['cancelled']])
  })

  it('stays locked until the cloud says itself that the move is off', async () => {
    const { departures, id, cloud, ended, again } = await locked()
    await departures.open(id)
    // Another account's cloud knows nothing of the move.
    cloud.account = 'grace'
    await expect(departures.free(id, 'agentSession.send')).rejects.toThrow('runtime_unavailable')
    cloud.account = 'ada'
    cloud.refusal = { status: 409, error: 'already_moving' }
    again.shift()!()
    await expect(departures.free(id, 'agentSession.send')).rejects.toThrow('runtime_unavailable')
    expect([ended, cloud.state]).toEqual([[], 'open'])
    cloud.refusal = undefined
    again.shift()!()
    await departures.free(id, 'agentSession.send')
    expect([ended, cloud.state]).toEqual([['cancelled'], 'cancelled'])
    // One that can't open it at all never will: the bot isn't locked for good.
    cloud.state = 'none'
    await departures.lock({ ...moveOf(id), moveId: '0d5f1c52-0f6c-4b53-9d55-0a7be8a4cf02' })
    cloud.refusal = { status: 404, error: 'unknown_move' }
    expect(await departures.open(id)).toEqual({ refused: 'unknown_move' })
    await departures.free(id, 'agentSession.send')
    expect(ended).toHaveLength(2)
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
    cloud.account = null
    // Signed out since: not opened, so a use needs no cloud.
    expect(await here.departures.open(id)).toBeNull()
    await here.departures.free(id, 'agentSession.send')
    expect(here.ended).toEqual(['cancelled'])
  })

  it('ends the locks of the chats at a later start when the first try failed', async () => {
    const first = await locked()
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

  it('is called off by every command that isn’t known as a read', async () => {
    const { id, store, departures } = await locked()
    const freed: string[] = []
    const records = {
      list: () => store.getBots(),
      departures: { leaving: departures.leaving, free: async (bot: string) => freed.push(bot) }
    }
    const webhooks = () => null
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the check reads only these
    const runtime = {
      parts: {
        bots: { records, botItems: { existingStore: async () => null } },
        host: { requireStore: () => store },
        commands: { automations: { getWebhooks: webhooks } }
      }
    } as unknown as Parameters<typeof callOffMoveOfUsedBot>[0]['runtime']
    const call = async (method: string, params: unknown) => {
      freed.length = 0
      await callOffMoveOfUsedBot({ runtime }, method, params)
      return freed.length
    }
    const [automation] = store.listAutomations()
    const home = store.getBots()[0]!.folderWorkspaceId
    expect(await call('bots.list', { botId: id })).toBe(0)
    expect(await call('bots.chats.seen', { botId: id })).toBe(0)
    expect(await call('agentSession.subscribe', { worktree: `id:folder:${home}` })).toBe(0)
    expect(await call('bots.madeTomorrow', { botId: id })).toBe(1)
    expect(await call('bots.update', { botId: 'another' })).toBe(0)
    expect(await call('agentSession.send', { envelope: { sessionId: 'x' }, text: id })).toBe(0)
    expect(await call('bots.groups.send', { groupId: 'g', text: id })).toBe(0)
    expect(await call('bots.access.decide', { requestId: 'r' })).toBe(1)
    expect(await call('agentSession.delete', { worktree: `id:folder:${home}` })).toBe(1)
    expect(await call('agentSession.mcp', { operation: { action: 'status' } })).toBe(0)
    // Opening its Home Chat only shows it, once there is one.
    expect(await call('bots.chat.open', { botId: id })).toBe(1)
    store.saveBot({ ...store.getBots()[0]!, chatSessionId: 'home' })
    expect(await call('bots.chat.open', { botId: id })).toBe(0)
    expect(await call('automation.runNow', { id: automation!.id })).toBe(1)
    expect(await call('agentSession.create', { envelope: {}, worktree: `id:folder:${home}` })).toBe(
      1
    )
    // Without a move there is nothing to wait for, so every command of everybody keeps its order.
    await departures.callOff(id)
    expect(callOffMoveOfUsedBot({ runtime }, 'bots.update', { botId: id })).toBeUndefined()
  })
})
