// Incident: slow bot writes/prunes serialized bots.items.owner.show on BotsDbWorkerClient's single
// worker queue, and synchronous botItemCommentMail queries against orchestration.db blocked orcad's
// main event loop. This contract enforces WAL read/write isolation, fallback safety, item_waiting_asks
// cache preservation (#59909), and off-thread fail-open comment-mail lookups at N and 10N scale.
import { mkdtempSync, renameSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setImmediate as nextLoopTurn } from 'node:timers/promises'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { botItemEventId } from '#shared/bots/items/bot-items'
import { BOT_ITEM_MAIL_ID_PREFIX } from '#shared/bots/items/bot-item-note-runs'
import SyncDatabase from '../../sqlite/sync-database'
import { inProcessWorker } from '../../worker-threads/in-process-worker.test-fixture'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { OrchestrationReaderClient } from '../../runtime/orchestration/db/reader-worker/orchestration-reader-client'
import {
  closeOrchestrationReader,
  handleOrchestrationRead
} from '../../runtime/orchestration/db/reader-worker/orchestration-reader-entry'
import type { OrchestrationReaderRequest } from '../../runtime/orchestration/db/reader-worker/orchestration-reader-protocol'
import { ownerShowBotItem, type BotItemViewDeps } from '../items/bot-item-views'
import { readBotItemCommentMail } from '../items/bot-item-comment-mail'
import { OWNER_DETAIL_DEADLINE_MS } from '../items/bot-items-link-join-deadline'
import type { BotItemBotActor, BotItemOwnerActor } from '../items/bot-items-input'
import { BOT_ITEMS_MIGRATIONS } from '../items/bot-items-schema'
import { trackDispatchLinks } from '../items/bot-item-dispatch-link-refs'
import { BOT_ITEMS_OWNER_METHODS } from '../../runtime/rpc/methods/bots/items/owner-methods'
import type { RpcContext } from '../../runtime/rpc/core'
import { BotItemsStore } from '../items/bot-items-store'
import { BotsDbWorkerClient } from './bots-db-worker-client'
import { closeBotsDbStores, handleBotsDbRequest } from './bots-db-worker-entry'
import { BOTS_DB_KEEP_WAITING_ASKS_OP, type BotsDbWorkerRequest } from './bots-db-worker-protocol'

const AGENT: BotItemBotActor = { kind: 'bot', botId: 'bot-1', chatId: 'chat-1' }
const OWNER: BotItemOwnerActor = { kind: 'owner' }
const LIST_WORKING = { botId: 'bot-1', statuses: ['working'] as const, limit: 20 }

const showQuery = (ref: string, limit = 50) => ({
  ref,
  botId: 'bot-1',
  newest: true,
  before: 0,
  after: 0,
  limit,
  recentLimit: 10,
  viewer: 'owner',
  eventsOnly: false
})

const itemInput = (title: string, links: { kind: 'dispatch'; ref: string }[] = []) => ({
  ownerBotId: 'bot-1',
  chatId: 'chat-1',
  source: { kind: 'home' as const, title: null },
  title,
  status: 'working' as const,
  links
})

function makeShowFixture(
  itemsStore: BotItemsStore,
  readLinkedWorkers: () => Promise<Map<string, unknown>> = async () => new Map()
) {
  const joinStub: unknown = {
    readLinkedWorkers,
    automationsById: () => new Map(),
    linkView: (link: { ref: string }) => ({ kind: 'dispatch', ref: link.ref, state: 'unknown' })
  }
  const deps: BotItemViewDeps = {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ownerShowBotItem calls only these three join methods.
    join: joinStub as BotItemViewDeps['join'],
    bots: () => [],
    owningChat: () => ({ id: 'chat-1', kind: 'home', title: 'Home Chat' })
  }
  const storeStub: unknown = {
    ownerShowRows: async (q: ReturnType<typeof showQuery>) => itemsStore.ownerShowRows(q)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ownerShowBotItem calls only ownerShowRows.
  const remoteStore = storeStub as Parameters<typeof ownerShowBotItem>[1]
  return { deps, remoteStore }
}

describe('BotsDbWorkerClient WAL reader & off-thread botItemCommentMail contract', () => {
  const dirs: string[] = []
  const cleanups: (() => void)[] = []

  const tempDir = (prefix: string): string => {
    const dir = mkdtempSync(join(tmpdir(), prefix))
    dirs.push(dir)
    return dir
  }

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    for (const cleanup of cleanups.splice(0).toReversed()) {
      cleanup()
    }
    closeBotsDbStores()
    closeOrchestrationReader()
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  function createSplitClient(exit?: Promise<number>) {
    const writerGates: Promise<void>[] = []
    const readerGates: Promise<void>[] = []
    const writerOps: string[] = []
    const readerOps: string[] = []
    const writer = inProcessWorker<BotsDbWorkerRequest>(async (request) => {
      writerOps.push(request.op)
      await writerGates.shift()
      return handleBotsDbRequest(request)
    })
    const reader = inProcessWorker<BotsDbWorkerRequest>(async (request) => {
      readerOps.push(request.op)
      await readerGates.shift()
      return handleBotsDbRequest(request, Date.now(), { readOnly: true })
    })
    const writerFactory = () => {
      const worker = writer.factory()
      if (exit) {
        vi.spyOn(worker, 'terminate').mockReturnValue(exit)
      }
      return worker
    }
    const client = new BotsDbWorkerClient(writerFactory, undefined, undefined, reader.factory)
    cleanups.push(() => client.dispose())
    return {
      client,
      writerControls: writer.controls,
      readerControls: reader.controls,
      writerGates,
      readerGates,
      counts: () => ({ writerCalls: writerOps.length, readerCalls: readerOps.length }),
      writerOps,
      readerOps
    }
  }

  // #87572: opening Activity on an idle writer paid a second thread startup after every retirement.
  it('keeps concurrent Activity reads on the idle writer before and after reader retirement', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { client, writerControls, readerControls, readerGates } = createSplitClient()
    const items = client.items(join(tempDir('bots-idle-'), 'items.sqlite'))
    const { uid } = await items.add(itemInput('Idle'), AGENT)
    const list = () => items.list(LIST_WORKING)
    const burst = async () => {
      for (const n of [1, 2, 5, 10, 20]) {
        await Promise.all(Array.from({ length: n }, list))
        await Promise.all([items.viewRows([uid], true), items.ownerShowRows(showQuery(uid))])
      }
    }
    await burst()
    expect(readerControls.spawned).toBe(0)
    const gate = Promise.withResolvers<void>()
    readerGates.push(gate.promise)
    const busy = items.comment(uid, 'Busy', AGENT)
    const first = list()
    await busy
    expect((await list()).items[0]?.uid).toBe(uid)
    gate.resolve()
    await first
    expect(readerControls.spawned).toBe(1)
    await vi.advanceTimersByTimeAsync(40_000)
    await items.newestNumber()
    await vi.advanceTimersByTimeAsync(25_000)
    await burst()
    expect(writerControls.spawned).toBe(1)
    expect(readerControls.spawned).toBe(1)
    await Promise.all([items.comment(uid, 'Busy', AGENT), list()])
    readerControls.crashesOn = () => true
    expect((await list()).items[0]?.uid).toBe(uid)
    await burst()
    expect(readerControls.spawned).toBe(2)
  })

  it('serves both display reads while a timed-out writer is retiring', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const exit = Promise.withResolvers<number>()
    const { client, writerControls, readerOps } = createSplitClient(exit.promise)
    const items = client.items(join(tempDir('bots-retire-'), 'items.sqlite'))
    const { uid } = await items.add(itemInput('Retiring'), AGENT)
    writerControls.hangsOn = () => true
    const timeout = expect(items.newestNumber()).rejects.toThrow('timed out')
    await vi.advanceTimersByTimeAsync(10_000)
    await timeout
    const list = items.list(LIST_WORKING)
    const reads = Promise.allSettled([list, items.ownerShowRows(showQuery(uid))])
    await vi.advanceTimersByTimeAsync(2_000)
    expect(await reads).toMatchObject([{ status: 'fulfilled' }, { status: 'fulfilled' }])
    expect(readerOps).toEqual(['list', 'ownerShowRows'])
    exit.resolve(1)
  })

  it('holds one WAL snapshot across list counts and rows, and across items and links', () => {
    const path = join(tempDir('bots-snapshot-'), 'items.sqlite')
    const writer = BotItemsStore.open(path)
    const { uid } = writer.add(itemInput('Snapshot', [{ kind: 'dispatch', ref: 'ctx_1' }]), AGENT)
    writer.dispose()
    const db = new SyncDatabase(path, { readonly: true })
    const reader = new BotItemsStore(db, true, true)
    cleanups.push(() => reader.dispose())
    const other = new SyncDatabase(path)
    cleanups.push(() => other.close())
    const prepare = db.prepare.bind(db)
    vi.spyOn(db, 'prepare').mockImplementation((sql) => {
      if (sql.includes('FROM items WHERE') && sql.includes('ORDER BY')) {
        other.exec("UPDATE items SET status = 'done'")
      }
      if (sql.includes('FROM item_links')) {
        other.exec('DELETE FROM item_links')
      }
      return prepare(sql)
    })
    const list = reader.list(LIST_WORKING)
    expect(list.counts.working).toBe(1)
    expect.soft(list.items).toHaveLength(1)
    const view = reader.viewRows([uid])
    expect(view.items[0]?.status).toBe('done')
    expect.soft(view.links[uid]?.[0]?.ref).toBe('ctx_1')
    expect(reader.viewRows([uid]).links[uid]).toBeUndefined()
  })

  it.each([8, 80])(
    'completes ownerShowRows, list, and viewRows immediately on the WAL reader while %i writes queue behind a blocked writer',
    async (queuedWrites) => {
      const path = join(tempDir('bots-wal-iso-'), 'bot-items.sqlite')
      const { client, writerGates, writerOps, readerOps, readerControls } = createSplitClient()
      const items = client.items(path)
      const { uid } = await items.add(itemInput('Initial title'), AGENT)

      // Hold a real SQLite WAL write transaction beside the blocked writer queue.
      const externalWriter = new SyncDatabase(path)
      cleanups.push(() => externalWriter.close())
      externalWriter.exec('BEGIN IMMEDIATE')

      const releaseWriter = Promise.withResolvers<void>()
      writerGates.push(releaseWriter.promise)
      let writesFinished = 0
      const pendingWrites = Array.from({ length: queuedWrites + 1 }, async (_, i) => {
        await items.comment(uid, `Write ${i}`, AGENT)
        writesFinished++
      })

      const [shown, listed, viewed] = await Promise.all([
        items.ownerShowRows(showQuery(uid)),
        items.list(LIST_WORKING),
        items.viewRows([uid], true)
      ])

      expect(writesFinished).toBe(0)
      expect(shown.record.uid).toBe(uid)
      expect(listed.items.map((item) => item.uid)).toEqual([uid])
      expect(viewed.items.map((item) => item.uid)).toEqual([uid])
      expect(readerOps).toEqual(['ownerShowRows', 'list', 'viewRows'])
      expect(writerOps.filter((op) => op === 'ownerShowRows' || op === 'list')).toEqual([])
      expect(writerOps).not.toContain(BOTS_DB_KEEP_WAITING_ASKS_OP)

      externalWriter.exec('COMMIT')
      releaseWriter.resolve()
      await Promise.all(pendingWrites)
      expect(writesFinished).toBe(queuedWrites + 1)

      const after = await items.ownerShowRows(showQuery(uid, queuedWrites + 10))
      expect(after.events).toHaveLength(queuedWrites + 2)
      expect(readerOps).toEqual(['ownerShowRows', 'list', 'viewRows', 'ownerShowRows'])
      expect(readerControls.spawned).toBe(1)
    }
  )

  it('withdraws queued read calls on AbortSignal without restarting the read-only worker', async () => {
    const path = join(tempDir('bots-wal-abort-'), 'bot-items.sqlite')
    const { client, readerControls, readerGates } = createSplitClient()
    const { uid } = await client.items(path).add(itemInput('Abortable read'), AGENT)

    const busy = client.items(path).comment(uid, 'Busy', AGENT)
    const releaseFirst = Promise.withResolvers<void>()
    readerGates.push(releaseFirst.promise)
    const first = client.call('items', path, 'ownerShowRows', [showQuery(uid)])
    const abort = new AbortController()
    const queued = client.call('items', path, 'ownerShowRows', [showQuery(uid)], abort.signal)
    abort.abort(new Error('left item'))

    await expect(queued).rejects.toThrow('left item')
    releaseFirst.resolve()
    await Promise.all([busy, first])
    expect(readerControls.spawned).toBe(1)
  })

  // #87572: close, cleanup and the lifetime Dispatch prefilter must see writes already sent.
  it('orders guards and the first linked Dispatch load behind a pending add', async () => {
    const path = join(tempDir('bots-order-'), 'items.sqlite')
    const { client, writerGates } = createSplitClient()
    const { remote, linkedDispatches } = trackDispatchLinks((around) => client.items(path, around))
    await remote.newestNumber()
    const gate = Promise.withResolvers<void>()
    writerGates.push(gate.promise)
    const add = remote.add(itemInput('Hold', [{ kind: 'dispatch', ref: 'ctx_C' }]), AGENT)
    const holds = remote.activeCleanupHolds({ dispatches: ['ctx_C'], prs: [], automations: [] })
    const chats = remote.openInChats('bot-1', ['chat-1'], 1)
    const links = linkedDispatches()
    await remote.list(LIST_WORKING)
    gate.resolve()
    await Promise.all([add, links])
    expect.soft((await holds).dispatches).toEqual(['ctx_C'])
    expect.soft((await chats).total).toBe(1)
    expect((await linkedDispatches()).has('ctx_C')).toBe(true)
  })

  it.each([100, 1000])(
    'keeps one chat candidate and invalidates only changed badges at %i',
    async (n) => {
      const path = join(tempDir('bots-count-'), 'items.sqlite')
      const seed = BotItemsStore.open(path)
      for (let i = 1; i < n; i++) {
        const { uid } = seed.add(itemInput('Closed'), AGENT)
        seed.close(uid, 'done', 'Done', AGENT)
      }
      const { uid } = seed.add(itemInput('Open'), AGENT)
      seed.dispose()
      const { client, readerControls } = createSplitClient()
      const items = client.items(path)
      await items.newestNumber()
      const prepare = vi.spyOn(SyncDatabase.prototype, 'prepare')
      const bots = Array.from({ length: n }, (_, i) => `bot-${i + 1}`)
      const counts = async () => {
        prepare.mockClear()
        await items.needsYou(bots, 1234)
        return prepare.mock.calls.filter(([sql]) =>
          /MAX\(others_last_event_id\)|MIN\(snoozed_until\)/.test(sql)
        ).length
      }
      await counts()
      // #87572: an ordered badge or event read started a cold worker for concurrent Activity lists.
      const activity = async () => {
        const { items: rows } = await items.list(LIST_WORKING)
        return items.viewRows([rows[0]!.uid], true)
      }
      for (const read of [() => items.needsYou(bots, 1234), () => items.latestEventId('bot-1')]) {
        await Promise.all([read(), activity(), activity()])
        expect(readerControls.spawned).toBe(0)
      }
      await items.comment(uid, 'Working', AGENT)
      expect.soft(await counts()).toBe(0)
      await items.set(uid, { status: 'needs_you', comment: 'Review?' }, AGENT)
      expect.soft(await counts()).toBe(2)
      const open = () => items.openInChats('bot-1', ['chat-1'], 1)
      await open()
      expect((await open()).total).toBe(1)
      const db = new SyncDatabase(path)
      cleanups.push(() => db.close())
      const source = prepare.mock.calls.some(([sql]) =>
        sql.includes('AS total FROM open_chat_items')
      )
        ? 'open_chat_items'
        : 'items'
      expect(
        db
          .prepare(
            `SELECT COUNT(*) AS n FROM ${source} WHERE owner_bot_id='bot-1' AND chat_id='chat-1'`
          )
          .get()?.n
      ).toBe(1)
      await items.close(uid, 'done', 'Done', AGENT)
      expect((await open()).total).toBe(0)
    }
  )

  it.skipIf(process.platform === 'win32')(
    'reopens both handles after moving an open WAL database',
    async () => {
      const path = join(tempDir('bots-replace-'), 'items.sqlite')
      const { client, readerOps } = createSplitClient()
      const items = client.items(path)
      const old = await items.add(itemInput('Old'), AGENT)
      await Promise.all([items.comment(old.uid, 'Busy', AGENT), items.list(LIST_WORKING)])
      for (const suffix of ['', '-wal', '-shm']) {
        renameSync(`${path}${suffix}`, `${path}.old${suffix}`)
      }
      BotItemsStore.open(path).dispose()
      const { uid } = await items.add(itemInput('New'), AGENT)
      expect((await items.list(LIST_WORKING)).items.map((i) => i.uid)).toEqual([uid])
      expect(readerOps).toEqual(['list', 'list'])
    }
  )

  it('retries on the writer when reader spawn fails', async () => {
    const writer = inProcessWorker<BotsDbWorkerRequest>((r) => handleBotsDbRequest(r))
    let attempts = 0
    const client = new BotsDbWorkerClient(writer.factory, undefined, undefined, () => {
      attempts++
      throw new Error('spawn failed')
    })
    cleanups.push(() => client.dispose())
    const items = client.items(join(tempDir('bots-spawn-'), 'items.sqlite'))
    const { uid } = await items.add(itemInput('Fallback'), AGENT)
    const write = items.comment(uid, 'Busy', AGENT)
    const [, listed] = await Promise.all([write, items.list(LIST_WORKING)])
    expect(listed.items[0]?.uid).toBe(uid)
    expect(attempts).toBe(1)
  })

  it.each([8, 80])('opens no mail database for %i event pages or a failed lookup', async (n) => {
    const store = BotItemsStore.open(':memory:')
    cleanups.push(() => store.dispose())
    const { uid } = store.add(itemInput('Events'), AGENT)
    const { deps, remoteStore } = makeShowFixture(store)
    const method = BOT_ITEMS_OWNER_METHODS.find((m) => m.name === 'bots.items.owner.show')!
    const getOrchestrationDb = vi.fn(() => null)
    const orchestration = { getOrchestrationDb, orchestrationDbPath: getOrchestrationDb }
    const runtime = {
      parts: { bots: { records: { assertEnabled: () => {} } }, orchestration },
      botItems: {
        ownerShow: (
          query: ReturnType<typeof showQuery>,
          options: Parameters<typeof ownerShowBotItem>[3]
        ) => ownerShowBotItem(deps, remoteStore, query, options)
      }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: event pages only need item rows and the owner context.
    const context = { runtime } as unknown as RpcContext
    const show = (item: string) =>
      method.handler(method.params.parse({ item, botId: 'bot-1', eventsOnly: true }), context)
    for (let i = 0; i < n; i++) {
      await show(uid)
    }
    expect.soft(getOrchestrationDb).not.toHaveBeenCalled()
    getOrchestrationDb.mockClear()
    await expect(show('999')).rejects.toMatchObject({ code: 'not_found' })
    expect(getOrchestrationDb).not.toHaveBeenCalled()
  })

  it('initializes on the writer and only admits current file-backed stores', async () => {
    const coldPath = join(tempDir('bots-wal-cold-'), 'bot-items.sqlite')
    for (const [pragma, migrated] of [
      [null, false],
      ['PRAGMA journal_mode = DELETE', true],
      [`PRAGMA user_version = ${BOT_ITEMS_MIGRATIONS.length - 1}`, true],
      [`PRAGMA user_version = ${BOT_ITEMS_MIGRATIONS.length + 5}`, false]
    ] as const) {
      const path = pragma ? join(tempDir('bots-wal-fallback-'), 'bot-items.sqlite') : coldPath
      if (pragma) {
        BotItemsStore.open(path).dispose()
        const raw = new SyncDatabase(path)
        raw.exec(pragma)
        raw.close()
      }
      const { client, counts } = createSplitClient()
      const items = client.items(path)
      expect((await items.list(LIST_WORKING)).items).toEqual([])
      expect(counts()).toEqual({ writerCalls: 1, readerCalls: 0 })
      if (migrated) {
        await Promise.all([items.add(itemInput('Busy'), AGENT), items.list(LIST_WORKING)])
        expect(counts()).toEqual({ writerCalls: 2, readerCalls: 1 })
      } else {
        await Promise.all([items.list(LIST_WORKING), items.list(LIST_WORKING)])
        expect(counts()).toEqual({ writerCalls: 3, readerCalls: 0 })
      }
    }

    {
      const { client, readerControls } = createSplitClient()
      expect((await client.items(':memory:').list(LIST_WORKING)).items).toEqual([])
      expect(readerControls.spawned).toBe(0)
    }
    {
      const custom = inProcessWorker<BotsDbWorkerRequest>((request) => handleBotsDbRequest(request))
      const client = new BotsDbWorkerClient(custom.factory)
      cleanups.push(() => client.dispose())
      await client.items(coldPath).list(LIST_WORKING)
      expect(custom.controls.spawned).toBe(1)
    }
  })

  it.each([100, 1_000])(
    'pairs %i events once per miss and repairs the kept row when the writer is free',
    async (eventCount) => {
      const path = join(tempDir('bots-wal-asks-'), 'bot-items.sqlite')
      const seed = BotItemsStore.open(path)
      const { uid } = seed.add(itemInput('Long ask item'), AGENT)
      seed.set(
        uid,
        {
          status: 'needs_you',
          ask: { questions: [{ prompt: 'Ship?', options: [{ label: 'Yes' }] }] }
        },
        AGENT
      )
      const seedAsk = seed.get(uid)!.questionEvent!
      const askEventId = botItemEventId(seedAsk)
      for (let i = 0; i < eventCount; i += 1) {
        seed.comment(uid, `Update ${i}`, AGENT)
      }
      seed.dispose()

      const inspectDb = new SyncDatabase(path)
      cleanups.push(() => inspectDb.close())
      inspectDb.exec('DROP TABLE item_waiting_asks; DROP INDEX idx_active_item_links_pr_nocase')
      const { client, writerOps, writerGates } = createSplitClient()
      const items = client.items(path)
      const prepare = vi.spyOn(SyncDatabase.prototype, 'prepare')
      const scans = () =>
        prepare.mock.calls.filter(
          ([sql]) => sql.trim() === 'SELECT * FROM item_events WHERE item_uid = ? ORDER BY id'
        ).length
      const show = () => items.ownerShowRows(showQuery(uid))
      await show()
      await show()
      await show()
      expect.soft(scans()).toBe(1)
      expect
        .soft(
          inspectDb
            .prepare(
              "SELECT name FROM sqlite_master WHERE name IN ('item_waiting_asks','idx_active_item_links_pr_nocase')"
            )
            .all()
        )
        .toHaveLength(2)
      closeBotsDbStores()
      await items.add(itemInput('Initialize writer'), AGENT)
      inspectDb.exec('DELETE FROM item_waiting_asks')
      const gate = Promise.withResolvers<void>()
      writerGates.push(gate.promise)
      const write = items.add(itemInput('Unrelated write'), AGENT)
      prepare.mockClear()
      const second = await show()
      await show()
      const viewed = await items.viewRows([uid], true)
      expect.soft(scans()).toBe(1)
      expect
        .soft(prepare.mock.calls.flat())
        .not.toContain('SELECT * FROM item_events WHERE item_uid = ? ORDER BY id DESC LIMIT ?')
      gate.resolve()
      await write
      expect((await show()).rows?.waitingAsks[uid]).toBe(askEventId)
      await items.newestNumber()
      expect(writerOps).toContain(BOTS_DB_KEEP_WAITING_ASKS_OP)
      expect(
        inspectDb.prepare('SELECT ask FROM item_waiting_asks WHERE item_uid = ?').get(uid)?.ask
      ).toBe(seedAsk)
      await items.comment(uid, 'Update after repair', AGENT)
      expect((await show()).rows?.waitingAsks[uid]).toBe(askEventId)
      expect(scans()).toBe(1)
      await items.ownerComment(uid, 'Answered', OWNER)
      expect((await show()).rows?.waitingAsks[uid]).toBeFalsy()
      expect(second.rows?.waitingAsks[uid]).toBe(askEventId)
      expect(viewed.waitingAsks[uid]).toBe(askEventId)
    }
  )

  it.each([1_000, 10_000])(
    'runs botItemCommentMail off-thread via OrchestrationReaderClient with 0 main-thread SQLite calls and 1 indexed lookup at %i messages',
    async (messageCount) => {
      const dir = tempDir('bots-comment-mail-')
      const orchDb = new OrchestrationDb(join(dir, 'orchestration.db'))
      cleanups.push(() => orchDb.close())
      const bigPayload = JSON.stringify({ blob: 'x'.repeat(2_048) })
      orchDb.db.exec('BEGIN IMMEDIATE')
      const insertMsg = orchDb.db.prepare(
        `INSERT INTO messages (id, run_id, from_handle, to_handle, subject, body, type, priority, payload, read, created_at)
         VALUES (?, 'run_legacy_local', 'owner', ?, 'note', 'body', 'status', 'normal', ?, 0, '2026-12-27T00:00:00Z')`
      )
      for (let i = 0; i < messageCount; i += 1) {
        insertMsg.run(`noise-msg-${i}`, 'orca_session_id:noise', bigPayload)
      }
      orchDb.db.exec('COMMIT')

      const itemsStore = BotItemsStore.open(join(dir, 'bot-items.sqlite'))
      cleanups.push(() => itemsStore.dispose())
      const { uid } = itemsStore.add(
        itemInput('Comment mail item', [{ kind: 'dispatch', ref: 'ctx_1' }]),
        AGENT
      )
      itemsStore.comment(uid, 'Agent update', AGENT)

      const read = vi.fn(handleOrchestrationRead)
      const readerWorker = inProcessWorker<OrchestrationReaderRequest>(read)
      const readerClient = new OrchestrationReaderClient(readerWorker.factory)
      cleanups.push(() => readerClient.dispose())

      let releaseLinkedWorkers: PromiseWithResolvers<void> | null = null
      const linked = vi.fn(async () => {
        await releaseLinkedWorkers?.promise
        return new Map()
      })
      const { deps, remoteStore } = makeShowFixture(itemsStore, linked)

      const show = () =>
        ownerShowBotItem(deps, remoteStore, showQuery(uid), {
          orchestrationDb: () => orchDb,
          orchestrationReader: readerClient
        })

      const mainPrepare = vi.spyOn(orchDb.db, 'prepare')
      expect((await show()).commentMail).toBeUndefined()
      expect(mainPrepare).not.toHaveBeenCalled()
      expect(read).toHaveBeenCalledTimes(0)

      itemsStore.ownerComment(uid, 'Please check this', OWNER)
      const eventId = botItemEventId(itemsStore.get(uid)!.lastEventId)
      const delivery = { eventId, sessionId: 'chat-1' }
      const mailId = `${BOT_ITEM_MAIL_ID_PREFIX}${eventId}`
      insertMsg.run(mailId, 'orca_session_id:chat-1', bigPayload)

      const protoPrepare = vi.spyOn(SyncDatabase.prototype, 'prepare')
      const unreadResult = await show()
      const workerSqls = protoPrepare.mock.calls
        .flat()
        .filter((sql) => sql.includes('FROM messages'))
      protoPrepare.mockRestore()

      expect(mainPrepare).not.toHaveBeenCalled()
      expect(read).toHaveBeenCalledTimes(1)
      expect(workerSqls).toEqual(['SELECT to_handle, read FROM messages WHERE id = ?'])
      expect(unreadResult.commentMail).toEqual(delivery)

      const plan = orchDb.db
        .prepare('EXPLAIN QUERY PLAN SELECT to_handle, read FROM messages WHERE id = ?')
        .all(mailId)
        .map((row) => String(row.detail ?? ''))
      expect(plan.some((line) => /SEARCH messages USING.*INDEX/i.test(line))).toBe(true)
      expect(plan.some((line) => /\bSCAN messages\b/i.test(line))).toBe(false)

      orchDb.db.prepare('UPDATE messages SET read = 1 WHERE id = ?').run(mailId)
      mainPrepare.mockClear()
      read.mockClear()
      expect((await show()).commentMail).toEqual({ ...delivery, read: true })
      expect(mainPrepare).not.toHaveBeenCalled()
      expect(read).toHaveBeenCalledTimes(1)

      read.mockClear()
      releaseLinkedWorkers = Promise.withResolvers<void>()
      linked.mockClear()
      const inParallel = show()
      await nextLoopTurn()
      await nextLoopTurn()
      expect(linked).toHaveBeenCalledOnce()
      expect(read).toHaveBeenCalledTimes(1)
      releaseLinkedWorkers.resolve()
      await inParallel
    }
  )

  it('fails open to undefined past the 4s optional cap when orchestration.db stalls without failing Activity', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const dir = tempDir('bots-comment-mail-stall-')
    const itemsStore = BotItemsStore.open(join(dir, 'bot-items.sqlite'))
    cleanups.push(() => itemsStore.dispose())
    const { uid } = itemsStore.add(itemInput('Stalled mail item'), AGENT)
    itemsStore.ownerComment(uid, 'Still waiting?', OWNER)

    const orchestrationDb = () => join(dir, 'orchestration.db')
    let pending: AbortSignal | undefined
    const stalledReader: Pick<OrchestrationReaderClient, 'readFile'> = {
      readFile: (_conn, _read, _args, signal) => {
        pending = signal
        return new Promise((_, reject) => signal?.addEventListener('abort', reject, { once: true }))
      }
    }
    const { deps, remoteStore } = makeShowFixture(itemsStore)

    const timersBefore = vi.getTimerCount()
    const shownPromise = ownerShowBotItem(deps, remoteStore, showQuery(uid), {
      orchestrationDb,
      orchestrationReader: stalledReader
    })

    await vi.advanceTimersByTimeAsync(OWNER_DETAIL_DEADLINE_MS - 1)
    expect(pending?.aborted).toBe(false)
    await vi.advanceTimersByTimeAsync(1)

    const shown = await shownPromise
    expect(pending?.aborted).toBe(true)
    expect(shown.item?.uid).toBe(uid)
    expect(shown.events.length).toBeGreaterThan(0)
    expect(shown.commentMail).toBeUndefined()
    expect(vi.getTimerCount()).toBe(timersBefore)

    const lookup = (readFile: OrchestrationReaderClient['readFile']) =>
      readBotItemCommentMail(shown.recent, orchestrationDb, OWNER_DETAIL_DEADLINE_MS, { readFile })
    expect(await lookup(() => Promise.reject(new Error('sqlite busy')))).toBeUndefined()
    expect(vi.getTimerCount()).toBe(timersBefore)

    const hit = await lookup(async () => ({ to_handle: 'orca_session_id:chat-1', read: 1 }))
    expect(hit).toEqual({
      eventId: botItemEventId(itemsStore.get(uid)!.lastEventId),
      sessionId: 'chat-1',
      read: true
    })
    expect(vi.getTimerCount()).toBe(timersBefore)
  })
})
