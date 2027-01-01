import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { Store } from '../../persistence/loading-store/store'
import { visibleFolderWorkspaces } from '../../persistence/migrating-orcad-catalog/source/catalog/orcad-source-visibility'
import { closeTestStores, createSqliteTestStore } from '../../persistence/persistence-test-harness'
import { collectLocalBotGroupHomes } from '../../runtime/window-ownership/runtime-window-ownership-bot-catalog'
import { BotController } from '../core/bot-controller'
import { localBotHomeFilesystem } from '../workspaces/bot-home'

const BOT_ID = 'c1b0a7de-6f0e-4d0c-9a53-0d9f5f0f4a11'
const move = {
  moveId: '5b0f2f0e-58c5-4d0e-8f3b-7c1f6f8f2a01',
  botId: BOT_ID,
  installationId: 'a3726ef1-0613-47a4-831c-ce0764261a9e',
  targetInstallationId: 'bc7a8696-8465-4f75-b359-2ae9906c08d1'
}
const otherMove = { ...move, moveId: '0d5f1c52-0f6c-4b53-9d55-0a7be8a4cf02' }
const input = { name: 'Scout', agent: 'codex' } as const

let root: string
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'orca-bot-arrival-'))
  installFakeAppEnvironment({ getPath: () => root })
})
afterEach(async () => {
  await closeTestStores()
  rmSync(root, { recursive: true, force: true })
})

const homes = () => readdirSync(join(root, 'bots'))

/** This computer, started on what the last run left on disk. */
function start(filesystem = localBotHomeFilesystem) {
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
    filesystem
  })
  return {
    store,
    bots,
    arrivals: bots.arrivals,
    stop: () => store.freezeWritesAsync(),
    live: () => bots.list().map(({ id }) => id),
    shown: () =>
      visibleFolderWorkspaces(store).length +
      collectLocalBotGroupHomes(store, join(root, 'bots')).size
  }
}

/** The first write that holds `state` fails, once `meanwhile` has run. */
function failSaveOf(store: Store, state: string, meanwhile = () => {}) {
  const flush = store.flushPendingOrThrowAsync
  let failed = false
  vi.spyOn(store, 'flushPendingOrThrowAsync').mockImplementation(async (...args) => {
    if (!failed && store.parts.bots.getBotOfferRow('botArrival', move.moveId)?.state === state) {
      failed = true
      meanwhile()
      await new Promise((resolve) => setImmediate(resolve))
      throw new Error('disk full')
    }
    return flush(...args)
  })
}

// Two computers acting as one bot, or none: what this one decided must outlive a stop and a late ask.
describe('a bot that moves here', () => {
  it('waits unseen through a restart, goes live under its own id, and a late cancel cannot undo it', async () => {
    const first = start()
    await first.arrivals.arrive(move, input)
    expect([first.live(), first.shown()]).toEqual([[], 0])
    expect(await first.arrivals.decision(move)).toBe('absent')
    await first.stop()

    const second = start()
    await second.arrivals.resume()
    await second.arrivals.arrive(move, input)
    expect([second.live(), second.shown(), homes().length]).toEqual([[], 0, 1])
    expect(await second.arrivals.open(move)).toBe('arrived')
    expect([second.live(), second.shown()]).toEqual([[BOT_ID], 1])
    expect(JSON.parse(readFileSync(join(root, 'bots', homes()[0]!, 'bot.json'), 'utf8')).id).toBe(
      BOT_ID
    )
    await second.stop()

    const third = start()
    expect(await third.arrivals.cancel(move)).toBe('arrived')
    expect(await third.arrivals.arrive(move, input)).toBe('arrived')
    expect(third.live()).toEqual([BOT_ID])
    expect(third.store.getBotsIncludingPending()).toHaveLength(1)
  })

  it('never arrives once cancelled, also when the cancel came first', async () => {
    const first = start()
    await first.arrivals.arrive(move, input)
    expect(await first.arrivals.cancel(move)).toBe('cancelled')
    expect(await first.arrivals.cancel(otherMove)).toBe('cancelled')
    expect([homes(), first.store.getFolderWorkspaces()]).toEqual([[], []])
    await first.stop()

    const second = start()
    for (const cancelled of [move, otherMove]) {
      expect(await second.arrivals.arrive(cancelled, input)).toBe('cancelled')
      expect(await second.arrivals.open(cancelled)).toBe('cancelled')
    }
    expect([homes(), second.store.getBotsIncludingPending()]).toEqual([[], []])
  })

  it('goes live at the next start when a stop cut it after the decision', async () => {
    const first = start()
    await first.arrivals.arrive(move, input)
    vi.spyOn(first.store, 'saveBot').mockImplementationOnce(() => {
      throw new Error('stopped')
    })
    expect(await first.arrivals.open(move)).toBe('arrived')
    expect(first.live()).toEqual([])
    await first.stop()

    const second = start()
    await second.arrivals.resume()
    expect(second.live()).toEqual([BOT_ID])
  })

  it('does not go live on a decision that did not reach the disk', async () => {
    const { store, arrivals, live } = start()
    await arrivals.arrive(move, input)
    let asked: Promise<unknown> | undefined
    failSaveOf(store, 'arrived', () => (asked = arrivals.decision(move)))
    await expect(arrivals.open(move)).rejects.toThrow('disk full')
    expect(await asked).toBe('absent')
    expect(live()).toEqual([])
    expect(await arrivals.cancel(move)).toBe('cancelled')
  })

  it('can be asked again after a stop while its home was being made', async () => {
    const first = start({
      ...localBotHomeFilesystem,
      reserveDirectory: async (path) => {
        mkdirSync(path, { recursive: true })
        await first.stop()
        throw new Error('stopped')
      }
    })
    await expect(first.arrivals.arrive(move, input)).rejects.toThrow()

    const second = start()
    await second.arrivals.resume()
    await second.arrivals.arrive(move, input)
    expect(await second.arrivals.open(move)).toBe('arrived')
    expect(second.bots.list().map(({ id, name }) => [id, name])).toEqual([[BOT_ID, 'Scout']])
    expect(second.store.getBotsIncludingPending()).toHaveLength(1)
  })

  it('reserves nothing when its first save fails', async () => {
    const { store, arrivals } = start()
    failSaveOf(store, 'arriving')
    await expect(arrivals.arrive(move, input)).rejects.toThrow('disk full')
    expect(store.getBotsIncludingPending()).toEqual([])
    expect(store.parts.bots.getBotOfferRow('botArrival', move.moveId)).toBeUndefined()
  })

  it('keeps a folder left by the same bot when a later move is cancelled', async () => {
    const left = join(root, 'bots', `scout-${BOT_ID}`)
    mkdirSync(left, { recursive: true })
    writeFileSync(join(left, 'bot.json'), JSON.stringify({ id: BOT_ID }))
    writeFileSync(join(left, 'SOUL.md'), 'kept')
    const { arrivals } = start()
    await arrivals.arrive(move, input).catch(() => undefined)
    expect(await arrivals.cancel(move)).toBe('cancelled')
    expect(readFileSync(join(left, 'SOUL.md'), 'utf8')).toBe('kept')
    expect(homes()).toHaveLength(1)
  })

  it('keeps a folder and a workspace it did not make when it gives up', async () => {
    let taken = ''
    const { store, arrivals } = start({
      ...localBotHomeFilesystem,
      reserveDirectory: async (path) => {
        taken = path
        mkdirSync(path, { recursive: true })
        writeFileSync(join(path, 'mine.txt'), 'kept')
        return false
      }
    })
    const group = store.createProjectGroup({ name: 'Mine', createdFrom: 'manual' })
    const mine = store.createFolderWorkspace({
      projectGroupId: group.id,
      name: 'Mine',
      folderPath: join(root, 'mine')
    })
    await expect(arrivals.arrive(move, input)).rejects.toThrow()
    expect(await arrivals.cancel(move)).toBe('cancelled')
    expect(existsSync(join(taken, 'mine.txt'))).toBe(true)
    expect(store.getFolderWorkspaces().map(({ id }) => id)).toEqual([mine.id])
    expect(store.getBotsIncludingPending()).toEqual([])
  })

  it('gives one bot and one move id to one arrival when several ask at once', async () => {
    const { store, bots, arrivals, live } = start()
    const sameMove = { ...move, botId: 'd2c1b8ef-7a1f-4e1d-8b64-1ea06a105b22' }
    const asked = await Promise.allSettled(
      [move, sameMove, otherMove].map((each, index) =>
        arrivals.arrive(each, { ...input, name: `Scout ${index}` })
      )
    )
    expect(asked.map(({ status }) => status)).toEqual(['fulfilled', 'rejected', 'rejected'])
    expect(store.getBotsIncludingPending()).toHaveLength(1)
    await expect(arrivals.cancel(sameMove)).rejects.toThrow('bot_move_conflict')
    for (const bad of [{ botId: '/../../outside' }, { botId: 'Bot_Upper' }, { moveId: '' }]) {
      await expect(arrivals.arrive({ ...otherMove, ...bad }, input)).rejects.toThrow()
    }
    expect([readdirSync(root).includes('outside'), homes().length]).toEqual([false, 1])
    expect(await arrivals.open(move)).toBe('arrived')
    expect(live()).toEqual([BOT_ID])
    await expect(arrivals.arrive(otherMove, input)).rejects.toThrow('bot_move_bot_exists')
    expect(bots.list()).toHaveLength(1)
  })
})
