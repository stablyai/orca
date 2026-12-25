import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { inProcessWorker } from '../../worker-threads/in-process-worker.test-fixture'
import { trackDispatchLinks, type TrackedBotItems } from './bot-item-dispatch-link-refs'
import type { BotItemBotActor } from '../bot-items-input'
import { BotsDbWorkerClient } from '../db-worker/bots-db-worker-client'
import { closeBotsDbStores, handleBotsDbRequest } from '../db-worker/bots-db-worker-entry'

const BOT: BotItemBotActor = { kind: 'bot', botId: 'b1', chatId: 'c1' }

describe('trackDispatchLinks', () => {
  const cleanups: (() => void)[] = []
  afterEach(() => cleanups.splice(0).forEach((cleanup) => cleanup()))

  /** The real client, queue, handler and store on a real file. */
  function openTracked(): TrackedBotItems {
    const dir = mkdtempSync(join(tmpdir(), 'bot-item-dispatch-link-refs-'))
    const client = new BotsDbWorkerClient(inProcessWorker(handleBotsDbRequest).factory)
    cleanups.push(() => {
      client.dispose()
      closeBotsDbStores()
      rmSync(dir, { recursive: true, force: true })
    })
    return trackDispatchLinks((around) => client.items(join(dir, 'bot-items.sqlite'), around))
  }

  async function addItem(tracked: TrackedBotItems, dispatchRefs: string[]): Promise<string> {
    const { uid } = await tracked.remote.add(
      {
        ownerBotId: BOT.botId,
        chatId: BOT.chatId,
        source: { kind: 'chat', title: null },
        title: 'Ship it',
        status: 'working',
        links: dispatchRefs.map((ref) => ({ kind: 'dispatch', ref }))
      },
      BOT
    )
    return uid
  }

  it('holds a Dispatch a moved bot’s imported rows link', async () => {
    // The old computer's store: the bot's item links a Dispatch this one has never seen.
    const source = openTracked()
    const uid = await addItem(source, ['d-moved'])
    const rows = await source.remote.exportMoveRows(BOT.botId)
    const target = openTracked()
    await addItem(target, ['d-here'])
    expect([...(await target.linkedDispatches())]).toEqual(['d-here'])

    await target.remote.importMoveRows(rows, {
      ids: { [BOT.botId]: 'b2' },
      fallbackChatId: 'c2',
      newIds: { [uid]: 'moved-uid' },
      ownerBotId: BOT.botId
    })

    expect([...(await target.linkedDispatches())].sort()).toEqual(['d-here', 'd-moved'])
  })

  it('holds a Dispatch linked while the load from the file is in flight', async () => {
    const tracked = openTracked()
    const uid = await addItem(tracked, ['d-stored'])

    const load = tracked.linkedDispatches()
    await tracked.remote.linkStartedWorker(uid, 'd-concurrent', { botId: 'b1', chatId: 'c1' })

    expect([...(await load)].sort()).toEqual(['d-concurrent', 'd-stored'])
  })
})
