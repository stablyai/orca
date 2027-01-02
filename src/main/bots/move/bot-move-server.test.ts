import { join } from 'node:path'
import { isRecord } from '#shared/validation/record'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import {
  CONNECTOR_CLIENT_LIMITS,
  CONNECTOR_PATHS,
  type ConnectorTrigger
} from '#shared/connectors/connector-cloud-contract'
import type { ConnectorResult } from '../../connector-cloud/connector-cloud-request'
import {
  pollClientHarness,
  settle
} from '../../connector-cloud/polling/connector-poll-client.test-fixture'
import { FAKE_BOT, fakeSeam } from '../../connector-cloud/fake-connector-seam.test-fixture'
import { Store } from '../../persistence/loading-store/store'
import { closeTestStores, createSqliteTestStore } from '../../persistence/persistence-test-harness'
import { BotController } from '../core/bot-controller'
import { localBotHomeFilesystem } from '../workspaces/bot-home'
import { botMarksHeard, botMarksSaid, stepBotMove } from './bot-move-server'

const h = pollClientHarness()
afterEach(closeTestStores)

const noCloud = {
  call: async () => ({ ok: false as const, retryAfterMs: null, status: null, error: null }),
  withConnection: async <T>(run: () => Promise<T>) => await run()
}

/** This computer, started on what the last run left on disk, with its real store. */
function start() {
  const root = h.userDataPath
  installFakeAppEnvironment({ getPath: () => root })
  const store = createSqliteTestStore(Store, { dataFile: join(root, 'orca-data.json') })
  const bots = new BotController({
    getStore: () => store,
    notifyBotsWritten: () => {},
    createFolderWorkspace: async (home) => store.createFolderWorkspace(home),
    deleteFolderWorkspace: async (id) => store.removeFolderWorkspace(id),
    deleteBotAutomations: async () => {},
    botsRoot: () => join(root, 'bots'),
    slackIconsRoot: () => join(root, 'icons'),
    shareRolesFile: () => join(root, 'roles.json'),
    connectorCloud: () => ({ ...noCloud, signedInAccount: () => 'ada' }),
    filesystem: { ...localBotHomeFilesystem }
  })
  const connect = (withMarks = true, triggers?: () => ConnectorTrigger[]) =>
    h.startClient(fakeSeam(), undefined, (machine) => {
      machine.triggers = triggers ?? machine.triggers
      machine.bots = () => store.getBots().map(({ id, name }) => ({ ...FAKE_BOT, id, name }))
      machine.botMarks = withMarks
        ? {
            said: (account) => botMarksSaid(store, account),
            heard: (...args) => botMarksHeard(store, ...args)
          }
        : undefined
    }).client
  return {
    store,
    bots,
    connect,
    mark: (id: string) => store.parts.bots.getBotOfferRow('botMark', id)
  }
}
const marksIn = (hello: unknown) => {
  const { bots, marks, deleted } = isRecord(hello) ? hello : {}
  return { bots: Array.isArray(bots) ? bots.length : 0, marks, deleted }
}

/** What the next hello would be sent for anyway. */
const change = (bots: BotController, botId: string, name: string) => bots.update(botId, { name })

// A bot somebody deleted comes back, or one that moved here is never heard of by its Slack app again.
describe('the mark of a bot that ever moved', () => {
  it('changes no byte of a hello where no bot ever moved', async () => {
    const { bots, connect } = start()
    await bots.create({ name: 'Scout', agent: 'claude' })
    const sent = async (client: ReturnType<typeof connect>) => {
      await settle(1_000)
      await client.settled()
      client.stop()
      return h.fake.hellos.splice(0).map((hello) => JSON.stringify(hello))
    }
    const before = await sent(connect(false))
    expect(before).toHaveLength(1)
    expect(await sent(connect())).toEqual(before)
  })

  it('goes along with the next list once the cloud names it, and no hello is sent for it', async () => {
    const { bots, store, connect, mark } = start()
    const { id } = await bots.create({ name: 'Scout', agent: 'claude' })
    store.parts.bots.saveBotOfferRow('botMark', id, { account: 'gus', mark: 'of-gus' })
    h.fake.botMarks.set(id, 'm1')
    h.fake.botMarks.set('of-another-profile', 'x')
    const client = connect()
    await settle(1_000)
    await client.settled()
    // The mark another account's cloud gave is not said to this one.
    expect(h.fake.hellos.map(marksIn)).toEqual([{ bots: 1, marks: undefined, deleted: undefined }])
    expect(mark(id)).toEqual({ account: 'ada', mark: 'm1' })
    expect(mark('of-another-profile')).toBeUndefined()
    await change(bots, id, 'Scout 2')
    client.sayChanged()
    await settle(1_000)
    expect(h.fake.hellos.map(marksIn)[1]).toEqual({
      bots: 1,
      marks: { [id]: 'm1' },
      deleted: undefined
    })
    client.stop()
    // Back here after somebody had deleted it, or gone from here without that.
    store.parts.bots.saveBotOfferRow('botMark', id, { account: 'ada', mark: 'm3', deleted: true })
    store.parts.bots.saveBotOfferRow('botMark', 'moved-on', { account: 'ada', mark: 'm4' })
    expect(botMarksSaid(store, 'ada')).toEqual({ marks: { [id]: 'm3' } })
  })

  it('counts when a hello is filled up with rules', async () => {
    const { bots, store, connect } = start()
    const { id } = await bots.create({ name: 'Scout', agent: 'claude' })
    store.parts.bots.saveBotOfferRow('botMark', id, { account: 'ada', mark: 'm'.repeat(30_000) })
    h.fake.botMarks.set(id, 'm'.repeat(30_000))
    const places = [`slack:T1:${'C'.repeat(11_000)}`]
    const client = connect(true, () =>
      Array.from({ length: CONNECTOR_CLIENT_LIMITS.maxHelloTriggers }, (_, n) => ({
        id: `rule-${n}`,
        automationId: 'auto',
        botId: id,
        source: 'slack' as const,
        event: 'slack.message',
        graceMinutes: 60,
        places
      }))
    )
    await settle(1_000)
    client.stop()
    const [hello] = h.fake.hellos
    expect(hello).toMatchObject({ triggersTruncated: true, marks: { [id]: expect.any(String) } })
    const size = Buffer.byteLength(JSON.stringify(hello))
    expect(size).toBeLessThanOrEqual(CONNECTOR_CLIENT_LIMITS.maxRequestBytes)
  })

  /** A bot with the mark `old` was deleted here, and Orca starts again beside `others` more bots. */
  async function deleted(others = 1) {
    const first = start()
    const { id } = await first.bots.create({ name: 'Scout', agent: 'claude' })
    for (let n = 0; n < others; n++) {
      await first.bots.create({ name: `Other ${n}`, agent: 'claude' })
    }
    first.store.parts.bots.saveBotOfferRow('botMark', id, { account: 'ada', mark: 'old' })
    await first.bots.delete({ botId: id, deleteFolder: true })
    await closeTestStores()
    h.fake.botMarks.set(id, 'old')
    const again = start()
    const [other] = again.store.getBots()
    return {
      ...again,
      id,
      other: other!.id,
      said: () => h.fake.hellos.map((hello) => marksIn(hello).deleted)
    }
  }

  it('goes with the word "deleted", beside whole lists, until the cloud says that it read it', async () => {
    h.fake.features = ['bots.pages']
    h.fake.readsMarks = false
    const { bots, other, connect, mark, id, said } = await deleted(21)
    const client = connect()
    await settle(1_000)
    await client.settled()
    // The first hello names no bots, and this cloud doesn't know the word yet.
    expect(said()).toEqual([undefined, { [id]: 'old' }])
    expect(mark(id)).toEqual({ account: 'ada', mark: 'old', deleted: true })
    h.fake.readsMarks = true
    await change(bots, other, 'Robin')
    client.sayChanged()
    await settle(1_000)
    await client.settled()
    expect([[...h.fake.botMarks], mark(id), said()]).toEqual([
      [],
      undefined,
      [undefined, { [id]: 'old' }, { [id]: 'old' }]
    ])
    await change(bots, other, 'Mira')
    client.sayChanged()
    await settle(1_000)
    expect(said()[3]).toBeUndefined()
    client.stop()
  })

  it('says what it knew of the bots as it began to send a long list', async () => {
    h.fake.features = ['bots.pages']
    const { bots, connect, other, store } = await deleted(21)
    store.parts.bots.saveBotOfferRow('botMark', other, { account: 'ada', mark: 'its' })
    h.fake.holdBefore.add(CONNECTOR_PATHS.botPages)
    const client = connect()
    await settle(1_000)
    await bots.delete({ botId: other, deleteFolder: true })
    h.fake.release(CONNECTOR_PATHS.botPages)
    await settle(1_000)
    // The list still has the bot.
    const paged = h.fake.hellos.map(marksIn).find(({ marks }) => marks)
    expect(paged).toMatchObject({ marks: { [other]: 'its' } })
    expect(paged!.deleted).not.toHaveProperty(other)
    expect(botMarksSaid(store, 'ada').deleted).toEqual({ [other]: 'its' })
    client.stop()
  })

  /** The cloud marked the bot, and somebody deleted it here before this computer heard so. */
  async function deletedUnheard() {
    const here = start()
    const { id } = await here.bots.create({ name: 'Scout', agent: 'claude' })
    const { id: other } = await here.bots.create({ name: 'Other', agent: 'claude' })
    h.fake.botMarks.set(id, 'm1')
    await here.bots.delete({ botId: id, deleteFolder: true })
    return { ...here, id, other }
  }

  it('is learned for a bot that was deleted before this computer knew it', async () => {
    const { bots, connect, id, other, mark } = await deletedUnheard()
    const client = connect()
    await settle(1_000)
    await client.settled()
    // No hello is sent for it: the next one deletes the bot.
    expect(mark(id)).toEqual({ account: 'ada', mark: 'm1', deleted: true })
    await change(bots, other, 'Robin')
    client.sayChanged()
    await settle(1_000)
    await client.settled()
    client.stop()
    expect([h.fake.botMarks.has(id), mark(id)]).toEqual([false, undefined])
  })

  it('of a later stay never deletes a bot that was deleted here before it came back', async () => {
    const { store, id, mark } = await deletedUnheard()
    const said = botMarksSaid(store, 'ada')
    expect(said.deleted).toEqual({ [id]: '' })
    // The cloud gives the bot to this computer, and answers the older list before the step.
    const cloud = {
      ...noCloud,
      signedInAccount: () => 'ada',
      call: async () => {
        botMarksHeard(store, 'ada', said, { marks: { [id]: 'm2' }, deleted: said.deleted })
        return { ok: false as const, retryAfterMs: null, status: null, error: null }
      }
    }
    const move = { botId: id, moveId: '5b0f2f0e-58c5-4d0e-8f3b-7c1f6f8f2a01' }
    expect(await stepBotMove(cloud, store, move, 'take')).toEqual({ refused: 'unreachable' })
    expect([mark(id), botMarksSaid(store, 'ada')]).toEqual([undefined, {}])
  })

  it('does not say a bot is deleted that is elsewhere by now, or that is still here', async () => {
    const { connect, mark, id, said, store } = await deleted()
    // It came back to another copy of this profile, whose mark is a newer one.
    h.fake.botMarks.set(id, 'new')
    const client = connect()
    await settle(1_000)
    await client.settled()
    expect(said()).toEqual([{ [id]: 'old' }])
    expect([h.fake.botMarks.get(id), mark(id)]).toEqual(['new', undefined])
    client.stop()
    store.parts.bots.saveBotOfferRow('botMark', id, { account: 'ada', mark: 'old', deleted: true })
    expect(botMarksSaid(store, 'ada').deleted).toEqual({ [id]: 'old' })
    vi.spyOn(store.parts.bots, 'hasBotId').mockReturnValue(true)
    expect(botMarksSaid(store, 'ada')).toEqual({})
  })

  it('stays as a step of a move gave it while a list was on its way', async () => {
    const { bots, store, mark } = start()
    const { id } = await bots.create({ name: 'Scout', agent: 'claude' })
    store.parts.bots.saveBotOfferRow('botMark', id, { account: 'ada', mark: 'm1' })
    const said = botMarksSaid(store, 'ada')
    store.parts.bots.saveBotOfferRow('botMark', id, { account: 'ada', mark: 'm3' })
    botMarksHeard(store, 'ada', said, { marks: { [id]: 'm2' }, deleted: { [id]: 'm1' } })
    expect(mark(id)).toEqual({ account: 'ada', mark: 'm3' })
  })

  it('is kept from a step of a move, and an unheard step is told from a refused one', async () => {
    const { store, mark } = start()
    let answer: ConnectorResult<unknown> = {
      ok: true,
      value: { state: 'taken', here: true, mark: 'm2' }
    }
    const asked: unknown[] = []
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a step uses only these two; the answers above are of its schema.
    const cloud = <Parameters<typeof stepBotMove>[0]>{
      signedInAccount: () => 'ada',
      call: async (path: string, body: unknown, _: unknown, options?: { method?: string }) => {
        asked.push([options?.method, path, body])
        return answer
      }
    }
    const move = { botId: 'b1', moveId: '5b0f2f0e-58c5-4d0e-8f3b-7c1f6f8f2a01' }
    expect(await stepBotMove(cloud, store, move, 'take')).toEqual({ state: 'taken', here: true })
    expect(mark('b1')).toEqual({ account: 'ada', mark: 'm2' })
    const failed = { ok: false as const, retryAfterMs: null }
    answer = { ...failed, status: 409, error: 'already_moving', moveId: 'other' }
    expect(await stepBotMove(cloud, store, move, 'open')).toEqual({
      refused: 'already_moving',
      moveId: 'other'
    })
    for (const [status, error] of [
      [null, null],
      [503, 'unavailable'],
      [404, null]
    ] as const) {
      answer = { ...failed, status, error }
      expect(await stepBotMove(cloud, store, move)).toEqual({ refused: 'unreachable' })
    }
    const path = `/v1/connector/bots/b1/moves/${move.moveId}`
    expect(asked.slice(0, 3)).toEqual([
      ['PUT', path, { v: 1, step: 'take' }],
      ['PUT', path, { v: 1, step: 'open' }],
      ['GET', path, undefined]
    ])
  })
})
