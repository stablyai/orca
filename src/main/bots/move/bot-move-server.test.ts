import { join } from 'node:path'
import { isRecord } from '#shared/validation/record'
import { afterEach, describe, expect, it } from 'vitest'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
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
    filesystem: { ...localBotHomeFilesystem }
  })
  const connect = () =>
    h.startClient(fakeSeam(), undefined, (machine) => {
      machine.bots = () => store.getBots().map(({ id, name }) => ({ ...FAKE_BOT, id, name }))
      machine.botMarks = {
        said: (account) => botMarksSaid(store, account),
        heard: (...args) => botMarksHeard(store, ...args)
      }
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

// A bot somebody deleted comes back, or one that moved here is never heard of by its Slack app again.
describe('the mark of a bot that ever moved', () => {
  it('is said with every list, and learned anew where it was lost', async () => {
    const { bots, store, connect, mark } = start()
    const { id } = await bots.create({ name: 'Scout', agent: 'claude' })
    store.parts.bots.saveBotOfferRow('botMark', id, { account: 'gus', mark: 'of-gus' })
    h.fake.botMarks.set(id, 'm1')
    h.fake.botMarks.set('of-another-profile', 'x')
    const client = connect()
    await settle(1_000)
    // The mark another account's cloud gave is not said to this one.
    expect(h.fake.hellos.map(marksIn)).toEqual([
      { bots: 1, marks: undefined, deleted: undefined },
      { bots: 1, marks: { [id]: 'm1' }, deleted: undefined }
    ])
    expect(mark(id)).toEqual({ account: 'ada', mark: 'm1' })
    expect(mark('of-another-profile')).toBeUndefined()
    client.stop()
    // Back here after somebody had deleted it, or gone from here without that.
    store.parts.bots.saveBotOfferRow('botMark', id, { account: 'ada', mark: 'm3', deleted: true })
    store.parts.bots.saveBotOfferRow('botMark', 'moved-on', { account: 'ada', mark: 'm4' })
    expect(botMarksSaid(store, 'ada')).toEqual({ marks: { [id]: 'm3' } })
  })

  it('goes with the word "deleted" until the cloud knows, also over a restart', async () => {
    const first = start()
    const { id } = await first.bots.create({ name: 'Scout', agent: 'claude' })
    first.store.parts.bots.saveBotOfferRow('botMark', id, { account: 'ada', mark: 'old' })
    await first.bots.delete({ botId: id, deleteFolder: true })
    await closeTestStores()

    // Another computer had it meanwhile, so the mark is a new one.
    h.fake.botMarks.set(id, 'new')
    const { connect, mark } = start()
    const client = connect()
    await settle(1_000)
    const deletions = h.fake.hellos.map((hello) => marksIn(hello).deleted)
    expect(deletions.slice(0, 2)).toEqual([{ [id]: 'old' }, { [id]: 'new' }])
    expect([...h.fake.botMarks]).toEqual([])
    expect(mark(id)).toBeUndefined()
    client.sayChanged()
    await settle(1_000)
    expect(marksIn(h.fake.hellos.at(-1)).deleted).toBeUndefined()
    client.stop()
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
