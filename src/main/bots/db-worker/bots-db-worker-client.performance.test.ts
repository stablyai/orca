// Incident: slow bot writes/prunes serialized bots.items.owner.show on BotsDbWorkerClient's single
// worker queue, and synchronous botItemCommentMail queries against orchestration.db blocked orcad's
// main event loop. This contract enforces WAL read/write isolation, fallback safety, item_waiting_asks
// cache preservation (#59909), and off-thread fail-open comment-mail lookups at N and 10N scale.
import { mkdtempSync, rmSync } from 'node:fs'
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
  orchDb: OrchestrationDb,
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
    owningChat: () => ({ id: 'chat-1', kind: 'home', title: 'Home Chat' }),
    orchestrationDb: () => orchDb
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

  function createSplitClient() {
    let writerGate: Promise<void> | null = null
    let readerGate: Promise<void> | null = null
    const writerOps: string[] = []
    const readerOps: string[] = []
    const writer = inProcessWorker<BotsDbWorkerRequest>(async (request) => {
      writerOps.push(request.op)
      if (writerGate) {
        const gate = writerGate
        writerGate = null
        await gate
      }
      return handleBotsDbRequest(request)
    })
    const reader = inProcessWorker<BotsDbWorkerRequest>(async (request) => {
      readerOps.push(request.op)
      if (readerGate) {
        const gate = readerGate
        readerGate = null
        await gate
      }
      return handleBotsDbRequest(request, Date.now(), { readOnly: true })
    })
    const client = new BotsDbWorkerClient(writer.factory, undefined, undefined, reader.factory)
    cleanups.push(() => client.dispose())
    return {
      client,
      readerControls: reader.controls,
      setWriterGate: (gate: Promise<void> | null) => {
        writerGate = gate
      },
      setReaderGate: (gate: Promise<void> | null) => {
        readerGate = gate
      },
      counts: () => ({ writerCalls: writerOps.length, readerCalls: readerOps.length }),
      resetCounts: () => {
        writerOps.length = 0
        readerOps.length = 0
      },
      writerOps,
      readerOps
    }
  }

  it.each([8, 80])(
    'completes ownerShowRows, list, and viewRows immediately on the WAL reader while %i writes queue behind a blocked writer',
    async (queuedWrites) => {
      const path = join(tempDir('bots-wal-iso-'), 'bot-items.sqlite')
      const { client, setWriterGate, counts, resetCounts, writerOps, readerOps } =
        createSplitClient()
      const items = client.items(path)
      const { uid } = await items.add(itemInput('Initial title'), AGENT)

      // Hold a real SQLite WAL write transaction beside the blocked writer queue.
      const externalWriter = new SyncDatabase(path, { timeout: 5000 })
      cleanups.push(() => {
        if (externalWriter.isTransaction) {
          externalWriter.exec('ROLLBACK')
        }
        externalWriter.close()
      })
      externalWriter.exec('BEGIN IMMEDIATE')

      resetCounts()
      const releaseWriter = Promise.withResolvers<void>()
      setWriterGate(releaseWriter.promise)
      let writesFinished = 0
      const pendingWrites: Promise<unknown>[] = [
        items.comment(uid, 'Blocked head write', AGENT).then(() => {
          writesFinished += 1
        })
      ]
      for (let i = 0; i < queuedWrites; i += 1) {
        pendingWrites.push(
          items.comment(uid, `Queued write ${i}`, AGENT).then(() => {
            writesFinished += 1
          })
        )
      }

      const [shown, listed, viewed] = await Promise.all([
        items.ownerShowRows(showQuery(uid)),
        items.list(LIST_WORKING),
        items.viewRows([uid], true)
      ])

      expect(writesFinished).toBe(0)
      expect(shown.record.uid).toBe(uid)
      expect(listed.items.map((item) => item.uid)).toEqual([uid])
      expect(viewed.items.map((item) => item.uid)).toEqual([uid])
      expect(counts().readerCalls).toBe(3)
      expect(readerOps).toEqual(['ownerShowRows', 'list', 'viewRows'])
      expect(writerOps.filter((op) => op === 'ownerShowRows' || op === 'list')).toEqual([])
      expect(writerOps).not.toContain(BOTS_DB_KEEP_WAITING_ASKS_OP)

      externalWriter.exec('COMMIT')
      releaseWriter.resolve()
      await Promise.all(pendingWrites)
      expect(writesFinished).toBe(queuedWrites + 1)

      const after = await items.ownerShowRows(showQuery(uid, queuedWrites + 10))
      expect(after.events).toHaveLength(queuedWrites + 2)
    }
  )

  it('withdraws queued read calls on AbortSignal without restarting the read-only worker', async () => {
    const path = join(tempDir('bots-wal-abort-'), 'bot-items.sqlite')
    const { client, readerControls, setReaderGate } = createSplitClient()
    const { uid } = await client.items(path).add(itemInput('Abortable read'), AGENT)

    const releaseFirst = Promise.withResolvers<void>()
    setReaderGate(releaseFirst.promise)
    const first = client.call('items', path, 'ownerShowRows', [showQuery(uid)])
    const abort = new AbortController()
    const queued = client.call('items', path, 'ownerShowRows', [showQuery(uid)], abort.signal)
    abort.abort(new Error('left item'))

    await expect(queued).rejects.toThrow('left item')
    releaseFirst.resolve()
    await first
    expect(readerControls.spawned).toBe(1)
  })

  it('falls back once to writer on cold, non-WAL, unmigrated, and newer-schema files, and bypasses readQueue for :memory: and custom factories', async () => {
    // 1. Cold missing file -> falls back once to writer, then subsequent reads hit readQueue.
    const coldPath = join(tempDir('bots-wal-cold-'), 'bot-items.sqlite')
    {
      const { client, counts, resetCounts } = createSplitClient()
      const items = client.items(coldPath)
      expect((await items.list(LIST_WORKING)).items).toEqual([])
      expect(counts()).toEqual({ writerCalls: 1, readerCalls: 1 })

      resetCounts()
      expect((await items.list(LIST_WORKING)).items).toEqual([])
      expect(counts()).toEqual({ writerCalls: 0, readerCalls: 1 })

      // WAL reader refreshes needsYou via data_version after writer commits and computes nextWaitingCheckBackAt.
      const { uid } = await items.add(itemInput('WAL cache check'), AGENT, 1_800_000_000_000)
      await items.set(uid, { status: 'needs_you', comment: 'Review?' }, AGENT, 1_800_000_000_500)
      expect((await items.needsYou(['bot-1'], 1_800_000_000_500)).counts).toEqual({ 'bot-1': 1 })
      await items.ownerStatus(
        { uids: [uid], to: 'waiting', note: 'CI check' },
        OWNER,
        1_800_000_001_000
      )
      expect((await items.needsYou(['bot-1'], 1_800_000_001_000)).counts).toEqual({})
      expect(await items.nextWaitingCheckBackAt(['bot-1'])).toBeGreaterThan(1_800_000_001_000)
    }

    // 2. Non-WAL (DELETE mode) & unmigrated (older user_version) -> fall back once to writer, then readQueue succeeds.
    for (const pragma of [
      'PRAGMA journal_mode = DELETE',
      `PRAGMA user_version = ${BOT_ITEMS_MIGRATIONS.length - 1}`
    ]) {
      const path = join(tempDir('bots-wal-fallback-'), 'bot-items.sqlite')
      BotItemsStore.open(path).dispose()
      const raw = new SyncDatabase(path)
      raw.exec(pragma)
      raw.close()

      const { client, counts, resetCounts } = createSplitClient()
      const items = client.items(path)
      await items.list(LIST_WORKING)
      expect(counts()).toEqual({ writerCalls: 1, readerCalls: 1 })
      resetCounts()
      await items.list(LIST_WORKING)
      expect(counts()).toEqual({ writerCalls: 0, readerCalls: 1 })
    }

    // 3. Newer-schema file -> falls back cleanly to writer and stops re-probing readQueue.
    const newerPath = join(tempDir('bots-wal-newer-'), 'bot-items.sqlite')
    {
      BotItemsStore.open(newerPath).dispose()
      const raw = new SyncDatabase(newerPath)
      raw.exec(`PRAGMA user_version = ${BOT_ITEMS_MIGRATIONS.length + 5}`)
      raw.close()

      const { client, counts, resetCounts } = createSplitClient()
      const items = client.items(newerPath)
      await items.list(LIST_WORKING)
      await items.list(LIST_WORKING)
      resetCounts()
      await items.list(LIST_WORKING)
      expect(counts()).toEqual({ writerCalls: 1, readerCalls: 0 })
    }

    // 4. :memory: and custom single factory bypass readQueue completely.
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
    'preserves item_waiting_asks cache hits (0 full-history scans) and non-blocking repair handoff on read-only WAL handles at %i events',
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
      const askEventId = botItemEventId(seed.get(uid)!.questionEvent!)
      for (let i = 0; i < eventCount; i += 1) {
        seed.comment(uid, `Update ${i}`, AGENT)
      }
      seed.dispose()

      const inspectDb = new SyncDatabase(path)
      cleanups.push(() => inspectDb.close())
      inspectDb.exec('DELETE FROM item_waiting_asks')

      const { client, writerOps } = createSplitClient()
      const items = client.items(path)
      expect((await items.ownerShowRows(showQuery(uid))).rows?.waitingAsks[uid]).toBe(askEventId)

      await nextLoopTurn()
      await items.newestNumber()
      await nextLoopTurn()
      expect(writerOps).toContain(BOTS_DB_KEEP_WAITING_ASKS_OP)
      expect(
        inspectDb.prepare('SELECT ask FROM item_waiting_asks WHERE item_uid = ?').all(uid)
      ).toHaveLength(1)

      const prepare = vi.spyOn(SyncDatabase.prototype, 'prepare')
      const second = await items.ownerShowRows(showQuery(uid))
      const viewed = await items.viewRows([uid], true)
      const fullHistoryScans = prepare.mock.calls.filter(
        ([sql]) => String(sql).trim() === 'SELECT * FROM item_events WHERE item_uid = ? ORDER BY id'
      ).length
      prepare.mockRestore()

      expect(fullHistoryScans).toBe(0)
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

      let readerRequests = 0
      const readerWorker = inProcessWorker<OrchestrationReaderRequest>((request) => {
        readerRequests += 1
        return handleOrchestrationRead(request)
      })
      const readerClient = new OrchestrationReaderClient(readerWorker.factory)
      cleanups.push(() => readerClient.dispose())

      await readerClient.read(orchDb, 'botItemCommentMail', { messageId: 'nonexistent' })
      readerRequests = 0

      let releaseLinkedWorkers: PromiseWithResolvers<void> | null = null
      let linkedWorkersStarted = false
      const { deps, remoteStore } = makeShowFixture(itemsStore, orchDb, async () => {
        linkedWorkersStarted = true
        if (releaseLinkedWorkers) {
          await releaseLinkedWorkers.promise
        }
        return new Map()
      })

      // 1. Common case (no unanswered owner comment): 0 main-thread calls, 0 reader calls.
      const mainPrepare = vi.spyOn(orchDb.db, 'prepare')
      const noOwner = await ownerShowBotItem(deps, remoteStore, showQuery(uid), {
        orchestrationDb: orchDb,
        orchestrationReader: readerClient
      })
      expect(noOwner.commentMail).toBeUndefined()
      expect(mainPrepare).not.toHaveBeenCalled()
      expect(readerRequests).toBe(0)

      // 2. Unanswered owner comment: 0 main-thread calls, 1 indexed worker lookup (unread then read).
      itemsStore.ownerComment(uid, 'Please check this', OWNER)
      const ownerCommentEventId = botItemEventId(itemsStore.get(uid)!.lastEventId)
      const mailId = `${BOT_ITEM_MAIL_ID_PREFIX}${ownerCommentEventId}`
      insertMsg.run(mailId, 'orca_session_id:chat-1', bigPayload)

      const protoPrepare = vi.spyOn(SyncDatabase.prototype, 'prepare')
      const unreadResult = await ownerShowBotItem(deps, remoteStore, showQuery(uid), {
        orchestrationDb: orchDb,
        orchestrationReader: readerClient
      })
      const workerSqls = protoPrepare.mock.calls
        .map(([sql]) => String(sql).trim())
        .filter((sql) => sql.includes('FROM messages'))
      protoPrepare.mockRestore()

      expect(mainPrepare).not.toHaveBeenCalled()
      expect(readerRequests).toBe(1)
      expect(workerSqls).toEqual(['SELECT to_handle, read FROM messages WHERE id = ?'])
      expect(unreadResult.commentMail).toEqual({
        eventId: ownerCommentEventId,
        sessionId: 'chat-1'
      })

      const plan = orchDb.db
        .prepare('EXPLAIN QUERY PLAN SELECT to_handle, read FROM messages WHERE id = ?')
        .all(mailId)
        .map((row) => String(row.detail ?? ''))
      expect(plan.some((line) => /SEARCH messages USING.*INDEX/i.test(line))).toBe(true)
      expect(plan.some((line) => /\bSCAN messages\b/i.test(line))).toBe(false)

      orchDb.db.prepare('UPDATE messages SET read = 1 WHERE id = ?').run(mailId)
      mainPrepare.mockClear()
      readerRequests = 0
      const readResult = await ownerShowBotItem(deps, remoteStore, showQuery(uid), {
        orchestrationDb: orchDb,
        orchestrationReader: readerClient
      })
      expect(mainPrepare).not.toHaveBeenCalled()
      expect(readerRequests).toBe(1)
      expect(readResult.commentMail).toEqual({
        eventId: ownerCommentEventId,
        sessionId: 'chat-1',
        read: true
      })

      // 3. Runs in parallel with botItemViewsFromRows (starts before readLinkedWorkers finishes).
      readerRequests = 0
      releaseLinkedWorkers = Promise.withResolvers<void>()
      const inParallel = ownerShowBotItem(deps, remoteStore, showQuery(uid), {
        orchestrationDb: orchDb,
        orchestrationReader: readerClient
      })
      await nextLoopTurn()
      await nextLoopTurn()
      expect(linkedWorkersStarted).toBe(true)
      expect(readerRequests).toBe(1)
      releaseLinkedWorkers.resolve()
      await inParallel
    }
  )

  it('fails open to undefined past the 4s optional cap when orchestration.db stalls without failing Activity', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const dir = tempDir('bots-comment-mail-stall-')
    const orchDb = new OrchestrationDb(join(dir, 'orchestration.db'))
    cleanups.push(() => orchDb.close())
    const itemsStore = BotItemsStore.open(join(dir, 'bot-items.sqlite'))
    cleanups.push(() => itemsStore.dispose())
    const { uid } = itemsStore.add(itemInput('Stalled mail item'), AGENT)
    itemsStore.ownerComment(uid, 'Still waiting?', OWNER)

    let aborted = false
    const stalledReader: Pick<OrchestrationReaderClient, 'read'> = {
      read: (_conn, _read, _args, signal) =>
        new Promise((_resolve, reject) => {
          signal?.addEventListener(
            'abort',
            () => {
              aborted = true
              reject(new Error('aborted'))
            },
            { once: true }
          )
        })
    }
    const { deps, remoteStore } = makeShowFixture(itemsStore, orchDb)

    const timersBefore = vi.getTimerCount()
    const shownPromise = ownerShowBotItem(deps, remoteStore, showQuery(uid), {
      orchestrationDb: orchDb,
      orchestrationReader: stalledReader
    })

    await vi.advanceTimersByTimeAsync(OWNER_DETAIL_DEADLINE_MS - 1)
    expect(aborted).toBe(false)
    await vi.advanceTimersByTimeAsync(1)

    const shown = await shownPromise
    expect(aborted).toBe(true)
    expect(shown.item?.uid).toBe(uid)
    expect(shown.events.length).toBeGreaterThan(0)
    expect(shown.commentMail).toBeUndefined()
    expect(vi.getTimerCount()).toBe(timersBefore)

    const errored = await readBotItemCommentMail(shown.recent, orchDb, OWNER_DETAIL_DEADLINE_MS, {
      read: () => Promise.reject(new Error('sqlite busy'))
    })
    expect(errored).toBeUndefined()
    expect(vi.getTimerCount()).toBe(timersBefore)

    const hit = await readBotItemCommentMail(shown.recent, orchDb, OWNER_DETAIL_DEADLINE_MS, {
      read: async () => ({ to_handle: 'orca_session_id:chat-1', read: 1 })
    })
    expect(hit).toEqual({
      eventId: botItemEventId(itemsStore.get(uid)!.lastEventId),
      sessionId: 'chat-1',
      read: true
    })
    expect(vi.getTimerCount()).toBe(timersBefore)
  })
})
