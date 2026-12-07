import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { inProcessWorker } from '../worker-threads/in-process-worker.test-fixture'
import { trackDispatchLinks, type TrackedBotItems } from './bot-item-dispatch-link-refs'
import { BotItemWriteRevisions } from './bot-item-write-revisions'
import type { BotItemBotActor } from './bot-items-input'
import { BotsDbWorkerClient } from './db-worker/bots-db-worker-client'
import { closeBotsDbStores, handleBotsDbRequest } from './db-worker/bots-db-worker-entry'

const BOT: BotItemBotActor = { kind: 'bot', botId: 'b1', chatId: 'c1' }

describe('trackDispatchLinks', () => {
  const cleanups: (() => void)[] = []
  afterEach(() => cleanups.splice(0).forEach((cleanup) => cleanup()))

  /** The real client, queue, handler and store on a real file. */
  function openTracked(writes?: BotItemWriteRevisions): TrackedBotItems {
    const dir = mkdtempSync(join(tmpdir(), 'bot-item-dispatch-link-refs-'))
    const client = new BotsDbWorkerClient(inProcessWorker(handleBotsDbRequest).factory)
    cleanups.push(() => {
      client.dispose()
      closeBotsDbStores()
      rmSync(dir, { recursive: true, force: true })
    })
    return trackDispatchLinks(
      (around) => client.items(join(dir, 'bot-items.sqlite'), around),
      writes
    )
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

  it('holds every Dispatch linked before and after its one load from the file', async () => {
    const tracked = openTracked()
    const uid = await addItem(tracked, ['d-stored'])
    expect([...(await tracked.linkedDispatches())]).toEqual(['d-stored'])

    await tracked.remote.comment(uid, 'hello', BOT)
    await tracked.remote.linkStartedWorker(uid, 'd-started', { botId: 'b1', chatId: 'c1' })
    await tracked.remote.link(
      uid,
      [
        { kind: 'pr', ref: 'org/repo#1' },
        { kind: 'dispatch', ref: 'd-linked' }
      ],
      BOT
    )
    await addItem(tracked, ['d-added'])
    await tracked.remote.close(uid, 'done', undefined, BOT)

    expect([...(await tracked.linkedDispatches())].sort()).toEqual([
      'd-added',
      'd-linked',
      'd-started',
      'd-stored'
    ])
  })

  it('holds a Dispatch linked while the load from the file is in flight', async () => {
    const tracked = openTracked()
    const uid = await addItem(tracked, ['d-stored'])

    const load = tracked.linkedDispatches()
    await tracked.remote.linkStartedWorker(uid, 'd-concurrent', { botId: 'b1', chatId: 'c1' })

    expect([...(await load)].sort()).toEqual(['d-concurrent', 'd-stored'])
  })

  it('orders item creation after a cleanup commit and lets the cleanup read proceed', async () => {
    const writes = new BotItemWriteRevisions()
    const tracked = openTracked(writes)
    const priorWrite = addItem(tracked, ['before'])
    const checkFinished = Promise.withResolvers<void>()
    const journalCommit = Promise.withResolvers<void>()
    const holds = () =>
      tracked.remote.activeCleanupHolds({
        dispatches: ['before', 'during'],
        prs: [],
        automations: []
      })
    const cleanup = writes.withCleanupFence(async () => {
      const active = await holds()
      checkFinished.resolve()
      expect(active.dispatches).toEqual(['before'])
      await journalCommit.promise
    })
    await checkFinished.promise
    const nextWrite = addItem(tracked, ['during'])
    try {
      expect((await holds()).dispatches).toEqual(['before'])
    } finally {
      journalCommit.resolve()
    }
    await cleanup
    await Promise.all([priorWrite, nextWrite])
    expect((await holds()).dispatches.sort()).toEqual(['before', 'during'])
  })
})
