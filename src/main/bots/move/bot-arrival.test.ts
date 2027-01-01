import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { Store } from '../../persistence/loading-store/store'
import { closeTestStores, createSqliteTestStore } from '../../persistence/persistence-test-harness'
import { BotController } from '../core/bot-controller'
import { localBotHomeFilesystem } from '../workspaces/bot-home'

const BOT_ID = 'c1b0a7de-6f0e-4d0c-9a53-0d9f5f0f4a11'
const move = {
  moveId: '5b0f2f0e-58c5-4d0e-8f3b-7c1f6f8f2a01',
  botId: BOT_ID,
  installationId: 'a3726ef1-0613-47a4-831c-ce0764261a9e',
  targetInstallationId: 'bc7a8696-8465-4f75-b359-2ae9906c08d1'
}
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
function start() {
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
    filesystem: localBotHomeFilesystem
  })
  const stop = () => store.freezeWritesAsync()
  return { store, stop, arrivals: bots.arrivals, live: () => bots.list().map(({ id }) => id) }
}

// Two computers acting as one bot, or none: what this one decided must outlive a stop and a late ask.
describe('a bot that moves here', () => {
  it('waits unseen with its own id through a restart, and a late cancel cannot undo its arrival', async () => {
    const first = start()
    await first.arrivals.arrive(move, input)
    expect(first.live()).toEqual([])
    expect(await first.arrivals.decision(move)).toBe('absent')
    await first.stop()

    const second = start()
    await second.arrivals.resume()
    expect(await second.arrivals.arrive(move, input)).toMatchObject({ id: BOT_ID })
    expect(second.live()).toEqual([])
    expect(homes()).toHaveLength(1)
    expect(await second.arrivals.open(move)).toBe('arrived')
    expect(second.live()).toEqual([BOT_ID])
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
    expect(homes()).toEqual([])
    const late = { ...move, moveId: '0d5f1c52-0f6c-4b53-9d55-0a7be8a4cf02' }
    expect(await first.arrivals.cancel(late)).toBe('cancelled')
    await first.stop()

    const second = start()
    for (const cancelled of [move, late]) {
      expect(await second.arrivals.arrive(cancelled, input)).toBe('cancelled')
      expect(await second.arrivals.open(cancelled)).toBe('cancelled')
    }
    expect(homes()).toEqual([])
    expect(second.store.getBotsIncludingPending()).toEqual([])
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
    expect(second.live()).toEqual([])
    await second.arrivals.resume()
    expect(second.live()).toEqual([BOT_ID])
  })

  it('does not go live on a decision that did not reach the disk', async () => {
    const { store, arrivals, live } = start()
    await arrivals.arrive(move, input)
    const flush = store.flushPendingOrThrowAsync
    vi.spyOn(store, 'flushPendingOrThrowAsync').mockImplementation(async (...args) => {
      if (store.parts.bots.getBotOfferRow('botArrival', move.moveId)?.state === 'arrived') {
        throw new Error('disk full')
      }
      return flush(...args)
    })
    await expect(arrivals.open(move)).rejects.toThrow('disk full')
    expect(live()).toEqual([])
    expect(await arrivals.decision(move)).toBe('absent')
    expect(await arrivals.cancel(move)).toBe('cancelled')
    expect(live()).toEqual([])
  })
})
