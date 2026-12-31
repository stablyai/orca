// Incident (#81891): every automation link re-read the host's automations, and each read copies and
// sorts them all, so viewing a long item list could hold the main process for over a second.
// Incident (Item 2464 PR 3): caller-cancelled owner.show calls kept queueing BotsDbWorkerClient
// and OrchestrationReaderClient follow-up joins and scanned the whole pending array per abort.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setImmediate as nextLoopTurn } from 'node:timers/promises'
import { afterEach, expect, it, vi } from 'vitest'
import { botItemEventId } from '#shared/bots/items/bot-items'
import { BOT_ITEM_MAIL_ID_PREFIX } from '#shared/bots/items/bot-item-note-runs'
import { inProcessWorker } from '../../worker-threads/in-process-worker.test-fixture'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import {
  orchestrationReader,
  OrchestrationReaderClient
} from '../../runtime/orchestration/db/reader-worker/orchestration-reader-client'
import {
  closeOrchestrationReader,
  handleOrchestrationRead
} from '../../runtime/orchestration/db/reader-worker/orchestration-reader-entry'
import type { OrchestrationReaderRequest } from '../../runtime/orchestration/db/reader-worker/orchestration-reader-protocol'
import { readDispatchWorkers } from '../../runtime/rpc/methods/orchestration/worker/session-workers-method'
import { BotsDbWorkerClient } from '../db-worker/bots-db-worker-client'
import { closeBotsDbStores, handleBotsDbRequest } from '../db-worker/bots-db-worker-entry'
import type { BotsDbWorkerRequest } from '../db-worker/bots-db-worker-protocol'
import type { BotWorkRuntime } from '../work/bot-work-runtime'
import { botItemViewsFromRows, ownerShowBotItem } from './bot-item-views'
import { BotItemLinkJoin } from './bot-items-link-join'
import { BotItemsStore } from './bot-items-store'

// Pre-load the lazy module readWorkers imports so cold Vitest transforms do not trip OWNER_DETAIL_DEADLINE_MS.
void readDispatchWorkers
const FIXED_NOW = 1_800_000_000_000
const TEST_DETAIL_DEADLINE_MS = 60_000
const dirs: string[] = []
const cleanups: (() => void)[] = []

afterEach(() => {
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

it('reads the automations once however many items link one', async () => {
  const store = BotItemsStore.open(':memory:')
  try {
    const items = Array.from({ length: 200 }, (_, index) => {
      const { uid } = store.add(
        {
          ownerBotId: 'bot-1',
          chatId: 'chat-1',
          source: { kind: 'home', title: null },
          title: `Item ${index}`,
          status: 'working',
          links: [{ kind: 'automation', ref: index === 199 ? 'gone' : `a${index}` }]
        },
        { kind: 'bot', botId: 'bot-1', chatId: 'chat-1' },
        1_800_000_000_000
      )
      return store.get(uid)!
    })
    let reads = 0
    const join = new BotItemLinkJoin(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: automation links read no worker state.
      {} as never,
      () => ({ pr: {}, issue: {} }),
      () => {
        reads += 1
        return Array.from({ length: 199 }, (_, index) => ({
          id: `a${index}`,
          name: `Check ${index}`,
          enabled: true
        }))
      }
    )
    const views = await botItemViewsFromRows(
      { join, bots: () => [], owningChat: () => ({ id: 'chat-1', kind: 'home', title: null }) },
      items,
      store.viewRows(items.map((item) => item.uid)),
      true
    )
    expect(reads).toBe(1)
    expect(views[7]!.links).toEqual([
      { kind: 'automation', ref: 'a7', name: 'Check 7', active: true }
    ])
    expect(views[199]!.links).toEqual([
      { kind: 'automation', ref: 'gone', name: null, active: false }
    ])
  } finally {
    store.dispose()
  }
})

function trackAbortListeners(signal: AbortSignal): () => number {
  let active = 0
  const add = signal.addEventListener.bind(signal)
  const remove = signal.removeEventListener.bind(signal)
  vi.spyOn(signal, 'addEventListener').mockImplementation((type, listener, options) => {
    if (type === 'abort') {
      active += 1
    }
    return add(type, listener, options)
  })
  vi.spyOn(signal, 'removeEventListener').mockImplementation((type, listener, options) => {
    if (type === 'abort') {
      active -= 1
    }
    return remove(type, listener, options)
  })
  return () => active
}

function observeQueueWithdrawal(queueContainer: unknown): {
  entryOps: () => number
  scans: () => number
  size: () => number
  restore: () => void
} {
  let entryOps = 0
  let scans = 0
  const spies: { mockRestore: () => void }[] = []
  const origFilter = Array.prototype.filter
  spies.push(
    vi.spyOn(Array.prototype, 'filter').mockImplementation(function (
      this: unknown[],
      callbackfn,
      thisArg
    ) {
      if (this === queueContainer) {
        entryOps += this.length
        scans += this.length
      }
      return origFilter.call(this, callbackfn, thisArg)
    })
  )
  if (queueContainer instanceof Map) {
    const origDelete = queueContainer.delete.bind(queueContainer)
    spies.push(
      vi.spyOn(queueContainer, 'delete').mockImplementation((key) => {
        entryOps += 1
        return origDelete(key)
      })
    )
    const origEntries = queueContainer.entries.bind(queueContainer)
    spies.push(
      vi.spyOn(queueContainer, 'entries').mockImplementation(() => {
        scans += queueContainer.size
        return origEntries()
      })
    )
    const origValues = queueContainer.values.bind(queueContainer)
    spies.push(
      vi.spyOn(queueContainer, 'values').mockImplementation(() => {
        scans += queueContainer.size
        return origValues()
      })
    )
    const origKeys = queueContainer.keys.bind(queueContainer)
    spies.push(
      vi.spyOn(queueContainer, 'keys').mockImplementation(() => {
        scans += queueContainer.size
        return origKeys()
      })
    )
    const origForEach = queueContainer.forEach.bind(queueContainer)
    spies.push(
      vi.spyOn(queueContainer, 'forEach').mockImplementation((callbackfn, thisArg) => {
        scans += queueContainer.size
        origForEach(callbackfn, thisArg)
      })
    )
    const origIter = queueContainer[Symbol.iterator].bind(queueContainer)
    spies.push(
      vi.spyOn(queueContainer, Symbol.iterator).mockImplementation(() => {
        scans += queueContainer.size
        return origIter()
      })
    )
  }
  return {
    entryOps: () => entryOps,
    scans: () => scans,
    size: () =>
      queueContainer instanceof Map
        ? queueContainer.size
        : Array.isArray(queueContainer)
          ? queueContainer.length
          : -1,
    restore: () => {
      for (const spy of spies) {
        spy.mockRestore()
      }
    }
  }
}

function makeLinkJoin(workRuntime: BotWorkRuntime): BotItemLinkJoin {
  const linkJoin = new BotItemLinkJoin(workRuntime, () => ({ pr: {}, issue: {} }))
  const origReadLinkedWorkers = linkJoin.readLinkedWorkers.bind(linkJoin)
  vi.spyOn(linkJoin, 'readLinkedWorkers').mockImplementation((refs, options) =>
    origReadLinkedWorkers(refs, { ...options, deadlineMs: TEST_DETAIL_DEADLINE_MS })
  )
  return linkJoin
}

it.each([10, 100])(
  'produces 0 obsolete follow-up joins and retains 0 flights, listeners, or queued reads across %i cancelled shows',
  async (count) => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-owner-show-cancel-perf-'))
    dirs.push(dir)
    const itemsPath = join(dir, 'bot-items.sqlite')
    const orchPath = join(dir, 'orchestration.db')

    const itemCount = count / 2
    const orchDb = new OrchestrationDb(orchPath)
    cleanups.push(() => orchDb.close())
    const dispatchIds = Array.from({ length: itemCount }, (_, index) => {
      const task = orchDb.tasks.createTask({
        runId: 'run_legacy_local',
        spec: `Worker ${index}`
      })
      const { dispatch } = orchDb.workerStarts.createStartingWorkerDispatch({
        creator: { kind: 'system' },
        maxDepth: 10,
        taskId: task.id,
        startOptions: { agent: 'codex' }
      })
      orchDb.dispatchCompletion.failDispatch(dispatch.id, 'exit', { workerProcessExited: true })
      return dispatch.id
    })

    const dbReaderGates: Promise<void>[] = []
    const dbReaderOps: string[] = []
    const dbWriter = inProcessWorker<BotsDbWorkerRequest>((req) => handleBotsDbRequest(req))
    const dbReader = inProcessWorker<BotsDbWorkerRequest>(async (req) => {
      dbReaderOps.push(req.op)
      await dbReaderGates.shift()
      return handleBotsDbRequest(req, FIXED_NOW, { readOnly: true })
    })
    const dbClient = new BotsDbWorkerClient(dbWriter.factory, undefined, dbReader.factory)
    cleanups.push(() => dbClient.dispose())

    const items = dbClient.items(itemsPath)
    const agent = { kind: 'bot', botId: 'bot-1', chatId: 'chat-1' } as const
    const owner = { kind: 'owner' } as const
    const uids: string[] = []
    for (let i = 0; i < itemCount; i++) {
      const { uid } = await items.add(
        {
          ownerBotId: 'bot-1',
          chatId: 'chat-1',
          source: { kind: 'home', title: null },
          title: `Item ${i}`,
          status: 'working',
          links: [{ kind: 'dispatch', ref: dispatchIds[i]! }]
        },
        agent
      )
      // Give the first half unanswered owner comments so Phase 2 queues both workerLineageRows
      // and botItemCommentMail within OrchestrationReaderClient's 100-entry queue cap.
      if (i < Math.floor(itemCount / 2)) {
        await items.ownerComment(uid, `Follow up ${i}`, owner)
        const eventId = botItemEventId((await items.get(uid))!.lastEventId)
        orchDb.db
          .prepare(
            `INSERT INTO messages (id, run_id, from_handle, to_handle, subject, body, type, priority, payload, read, created_at)
             VALUES (?, 'run_legacy_local', 'owner', 'orca_session_id:chat-1', 'note', 'body', 'status', 'normal', '{}', 0, '2026-12-27T00:00:00Z')`
          )
          .run(`${BOT_ITEM_MAIL_ID_PREFIX}${eventId}`)
      }
      uids.push(uid)
    }

    // Warm the read-only items worker so ownerShowRows dispatches through readQueue.
    await Promise.all([
      items.comment(uids[0]!, 'Warm', agent),
      items.list({ botId: 'bot-1', statuses: ['working'], limit: 5 })
    ])
    // Re-add an unanswered owner comment on uids[0] so the live successor exercises commentMail too.
    await items.ownerComment(uids[0]!, 'Live check?', owner)
    const liveEventId = botItemEventId((await items.get(uids[0]!))!.lastEventId)
    orchDb.db
      .prepare(
        `INSERT INTO messages (id, run_id, from_handle, to_handle, subject, body, type, priority, payload, read, created_at)
         VALUES (?, 'run_legacy_local', 'owner', 'orca_session_id:chat-1', 'note', 'body', 'status', 'normal', '{}', 1, '2026-12-27T00:00:00Z')`
      )
      .run(`${BOT_ITEM_MAIL_ID_PREFIX}${liveEventId}`)

    const orchReaderGates: Promise<void>[] = []
    const orchReaderOps: string[] = []
    const orchWorker = inProcessWorker<OrchestrationReaderRequest>(async (req) => {
      orchReaderOps.push(req.read)
      await orchReaderGates.shift()
      return handleOrchestrationRead(req)
    })
    const orchClient = new OrchestrationReaderClient(orchWorker.factory)
    cleanups.push(() => orchClient.dispose())
    vi.spyOn(orchestrationReader(), 'read').mockImplementation((conn, readName, args, signal) =>
      orchClient.read(conn, readName, args, signal)
    )

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: offline failed workers read only the DB and an empty status snapshot.
    const workRuntime = {
      parts: {
        orchestration: {
          getOrchestrationDb: () => orchDb,
          getOrchestrationFleetAgentStatusSnapshot: () => []
        },
        host: { getAgentStatusSnapshotFn: null }
      }
    } as unknown as BotWorkRuntime
    const linkJoin = makeLinkJoin(workRuntime)
    const deps = {
      join: linkJoin,
      bots: () => [],
      owningChat: () => ({ id: 'chat-1', kind: 'home' as const, title: 'Home Chat' })
    }
    const showQuery = (ref: string) => ({
      ref,
      botId: 'bot-1',
      newest: true,
      before: 0,
      after: 0,
      limit: 50,
      recentLimit: 10,
      viewer: 'owner',
      eventsOnly: false
    })

    // Phase 1: N shows cancelled while queued in BotsDbWorkerClient produce 0 obsolete DB or join ops.
    dbReaderOps.length = 0
    orchReaderOps.length = 0
    const dbBlocker = Promise.withResolvers<void>()
    dbReaderGates.push(dbBlocker.promise)
    const dbHold = items.list({ botId: 'bot-1', statuses: ['working'], limit: 5 })
    await nextLoopTurn()

    const phase1Controllers = Array.from({ length: count }, () => new AbortController())
    const phase1Listeners = phase1Controllers.map((c) => trackAbortListeners(c.signal))
    const phase1Calls = phase1Controllers.map((controller, i) =>
      ownerShowBotItem(deps, items, showQuery(uids[i % itemCount]!), {
        orchestrationDb: () => orchDb,
        orchestrationReader: orchClient,
        commentMailDeadlineMs: TEST_DETAIL_DEADLINE_MS,
        signal: controller.signal
      })
    )
    const dbReadPending = dbClient['readQueue']!['queue']
    for (let turn = 0; turn < count * 2 && dbReadPending.size < count; turn++) {
      await nextLoopTurn()
    }
    expect(dbReadPending.size).toBe(count)
    const phase1QueueObs = observeQueueWithdrawal(dbReadPending)
    for (const controller of phase1Controllers) {
      controller.abort(new Error('cancelled while db queued'))
    }
    expect(phase1QueueObs.entryOps()).toBeLessThanOrEqual(count)
    expect(phase1QueueObs.scans()).toBe(0)
    expect(phase1QueueObs.size()).toBe(0)
    phase1QueueObs.restore()

    const phase1Settled = await Promise.allSettled(phase1Calls)
    expect(phase1Settled.every((entry) => entry.status === 'rejected')).toBe(true)
    dbBlocker.resolve()
    await dbHold
    await nextLoopTurn()

    expect(dbReaderOps).toEqual(['list'])
    expect(orchReaderOps).toEqual([])
    expect(dbReader.controls.spawned).toBe(1)
    expect(phase1Listeners.reduce((sum, countOf) => sum + countOf(), 0)).toBe(0)

    // Phase 2: N shows (2 per flight) cancelled while queued behind a blocked OrchestrationReaderClient
    // produce 0 obsolete worker/mail reads, 0 worker restarts, and 0 leaked listeners, then a live successor succeeds.
    const orchBlocker = Promise.withResolvers<void>()
    orchReaderGates.push(orchBlocker.promise)
    const orchHold = orchClient.readFile(orchPath, 'botItemCommentMail', { messageId: 'blocker' })
    await nextLoopTurn()

    const phase2Controllers = Array.from({ length: count }, () => new AbortController())
    const phase2Listeners = phase2Controllers.map((c) => trackAbortListeners(c.signal))
    const phase2Calls = phase2Controllers.map((controller, i) =>
      ownerShowBotItem(deps, items, showQuery(uids[i % itemCount]!), {
        orchestrationDb: () => orchDb,
        orchestrationReader: orchClient,
        commentMailDeadlineMs: TEST_DETAIL_DEADLINE_MS,
        signal: controller.signal
      })
    )
    // Deterministic admission barrier: wait until every show reaches the join and enqueues behind the blocker.
    const expectedQueuedOrchReads = itemCount + Math.floor(itemCount / 2) * 2
    const orchPending = orchClient['queue']['queue']
    const pendingSubscribers = () =>
      [...linkJoin['detail']['pending'].values()].reduce(
        (sum, flight) => sum + flight.subscribers.size,
        0
      )
    for (let turn = 0; turn < count * 4; turn++) {
      if (
        linkJoin['detail']['pending'].size === itemCount &&
        pendingSubscribers() === count &&
        orchPending.size === expectedQueuedOrchReads
      ) {
        break
      }
      await nextLoopTurn()
    }
    expect(linkJoin['detail']['pending'].size).toBe(itemCount)
    expect(pendingSubscribers()).toBe(count)
    expect(orchPending.size).toBe(expectedQueuedOrchReads)

    const phase2QueueObs = observeQueueWithdrawal(orchPending)
    for (const controller of phase2Controllers) {
      controller.abort(new Error('cancelled while reader blocked'))
    }
    expect(phase2QueueObs.entryOps()).toBeLessThanOrEqual(count)
    expect(phase2QueueObs.scans()).toBe(0)
    expect(phase2QueueObs.size()).toBe(0)
    expect(linkJoin['detail']['pending'].size).toBe(0)
    phase2QueueObs.restore()

    const phase2Settled = await Promise.allSettled(phase2Calls)
    expect(phase2Settled.every((entry) => entry.status === 'rejected')).toBe(true)

    orchBlocker.resolve()
    await orchHold
    for (let turn = 0; turn < 4; turn++) {
      await nextLoopTurn()
    }

    expect(orchReaderOps).toEqual(['botItemCommentMail'])
    expect(orchWorker.controls.spawned).toBe(1)
    expect(phase2Listeners.reduce((sum, countOf) => sum + countOf(), 0)).toBe(0)

    // Live successor for the exact same item succeeds cleanly with fresh flight, worker state, and commentMail.
    orchReaderOps.length = 0
    const live = await ownerShowBotItem(deps, items, showQuery(uids[0]!), {
      orchestrationDb: () => orchDb,
      orchestrationReader: orchClient,
      commentMailDeadlineMs: TEST_DETAIL_DEADLINE_MS
    })
    expect(live.item?.uid).toBe(uids[0])
    expect(live.workersTimedOut).toBeUndefined()
    expect(live.commentMail).toEqual({
      eventId: liveEventId,
      sessionId: 'chat-1',
      read: true
    })
    expect(live.item?.links[0]).toMatchObject({
      kind: 'dispatch',
      ref: dispatchIds[0],
      state: 'failed'
    })
    expect(orchReaderOps).toContain('workerLineageRows')
    expect(orchReaderOps).toContain('botItemCommentMail')
    expect(orchWorker.controls.spawned).toBe(1)
  }
)

it.each([10, 100])(
  'withdraws %i cancelled queued shows in O(1) without scanning unrelated survivors',
  async (count) => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-owner-show-queue-o1-'))
    dirs.push(dir)
    const itemsPath = join(dir, 'bot-items.sqlite')
    const orchPath = join(dir, 'orchestration.db')

    const orchDb = new OrchestrationDb(orchPath)
    cleanups.push(() => orchDb.close())
    const task = orchDb.tasks.createTask({ runId: 'run_legacy_local', spec: 'Worker 0' })
    const { dispatch } = orchDb.workerStarts.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: 10,
      taskId: task.id,
      startOptions: { agent: 'codex' }
    })
    orchDb.dispatchCompletion.failDispatch(dispatch.id, 'exit', { workerProcessExited: true })

    const dbReaderGates: Promise<void>[] = []
    const dbReaderOps: string[] = []
    const dbWriter = inProcessWorker<BotsDbWorkerRequest>((req) => handleBotsDbRequest(req))
    const dbReader = inProcessWorker<BotsDbWorkerRequest>(async (req) => {
      dbReaderOps.push(req.op)
      await dbReaderGates.shift()
      return handleBotsDbRequest(req, FIXED_NOW, { readOnly: true })
    })
    const dbClient = new BotsDbWorkerClient(dbWriter.factory, undefined, dbReader.factory)
    cleanups.push(() => dbClient.dispose())

    const items = dbClient.items(itemsPath)
    const agent = { kind: 'bot', botId: 'bot-1', chatId: 'chat-1' } as const
    const { uid } = await items.add(
      {
        ownerBotId: 'bot-1',
        chatId: 'chat-1',
        source: { kind: 'home', title: null },
        title: 'Queued item',
        status: 'working',
        links: [{ kind: 'dispatch', ref: dispatch.id }]
      },
      agent
    )
    // Warm readQueue so display reads route through it.
    await Promise.all([
      items.comment(uid, 'Warm', agent),
      items.list({ botId: 'bot-1', statuses: ['working'], limit: 5 })
    ])
    dbReaderOps.length = 0

    const orchWorker = inProcessWorker<OrchestrationReaderRequest>((req) =>
      handleOrchestrationRead(req)
    )
    const orchClient = new OrchestrationReaderClient(orchWorker.factory)
    cleanups.push(() => orchClient.dispose())
    vi.spyOn(orchestrationReader(), 'read').mockImplementation((conn, readName, args, signal) =>
      orchClient.read(conn, readName, args, signal)
    )

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: offline failed worker reads only the DB and an empty status snapshot.
    const workRuntime = {
      parts: {
        orchestration: {
          getOrchestrationDb: () => orchDb,
          getOrchestrationFleetAgentStatusSnapshot: () => []
        },
        host: { getAgentStatusSnapshotFn: null }
      }
    } as unknown as BotWorkRuntime
    const linkJoin = makeLinkJoin(workRuntime)
    const deps = {
      join: linkJoin,
      bots: () => [],
      owningChat: () => ({ id: 'chat-1', kind: 'home' as const, title: 'Home Chat' })
    }
    const showQuery = {
      ref: uid,
      botId: 'bot-1',
      newest: true,
      before: 0,
      after: 0,
      limit: 50,
      recentLimit: 10,
      viewer: 'owner',
      eventsOnly: false
    }

    const blocker = Promise.withResolvers<void>()
    dbReaderGates.push(blocker.promise)
    const activeHold = items.list({ botId: 'bot-1', statuses: ['working'], limit: 5 })
    await nextLoopTurn()

    const survivorOrder: string[] = []
    const survivorBefore = items
      .list({ botId: 'bot-1', statuses: ['working'], limit: 1 })
      .then((res) => (survivorOrder.push('before'), res))
    const half = count / 2
    const firstControllers = Array.from({ length: half }, () => new AbortController())
    const firstCancelled = firstControllers.map((c) =>
      ownerShowBotItem(deps, items, showQuery, {
        orchestrationDb: () => orchDb,
        signal: c.signal
      })
    )
    const survivorMiddle = items
      .list({ botId: 'bot-1', statuses: ['working'], limit: 2 })
      .then((res) => (survivorOrder.push('middle'), res))
    const secondControllers = Array.from({ length: half }, () => new AbortController())
    const secondCancelled = secondControllers.map((c) =>
      ownerShowBotItem(deps, items, showQuery, {
        orchestrationDb: () => orchDb,
        signal: c.signal
      })
    )
    const survivorAfter = items
      .list({ botId: 'bot-1', statuses: ['working'], limit: 3 })
      .then((res) => (survivorOrder.push('after'), res))

    const dbReadPending = dbClient['readQueue']!['queue']
    const expectedOccupied = count + 3
    for (let turn = 0; turn < count * 2 && dbReadPending.size < expectedOccupied; turn++) {
      await nextLoopTurn()
    }
    expect(dbReadPending.size).toBe(expectedOccupied)

    const queueObs = observeQueueWithdrawal(dbReadPending)
    for (const c of [...firstControllers, ...secondControllers]) {
      c.abort(new Error('disconnect burst'))
    }
    expect(queueObs.entryOps()).toBeLessThanOrEqual(count)
    expect(queueObs.scans()).toBe(0)
    expect(queueObs.size()).toBe(3)
    queueObs.restore()

    const settled = await Promise.allSettled([...firstCancelled, ...secondCancelled])
    expect(settled.every((entry) => entry.status === 'rejected')).toBe(true)

    blocker.resolve()
    await activeHold
    await Promise.all([survivorBefore, survivorMiddle, survivorAfter])

    expect(survivorOrder).toEqual(['before', 'middle', 'after'])
    expect(dbReaderOps).toEqual(['list', 'list', 'list', 'list'])
    expect(dbReader.controls.spawned).toBe(1)

    const live = await ownerShowBotItem(deps, items, showQuery, {
      orchestrationDb: () => orchDb,
      orchestrationReader: orchClient,
      commentMailDeadlineMs: TEST_DETAIL_DEADLINE_MS
    })
    expect(live.item?.uid).toBe(uid)
    expect(live.item?.links[0]).toMatchObject({
      kind: 'dispatch',
      ref: dispatch.id,
      state: 'failed'
    })
  }
)
