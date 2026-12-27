import { afterEach, describe, expect, it, vi } from 'vitest'
import { makeTestBotItem } from '#shared/bots/items/bot-item.test-fixture'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { orchestrationReader } from '../../runtime/orchestration/db/reader-worker/orchestration-reader-client'
import { BotItemLinkJoin } from './bot-items-link-join'
import { LinkedWorkerKeepQueue } from './bot-items-linked-worker-keep-queue'
import type { Bot } from '#shared/bot-types'
import { BotItemsListReadSchema, type BotItemsListRead } from '#shared/bots/items/bot-item-schema'
import { loadBotItemsList } from '#shared/bots/items/bot-items-list-load'
import type { BotItemPullRequest } from '#shared/bots/items/bot-items'
import { makeTestBot } from '../core/bot.test-fixture'
import type { BotWorkWorker } from '../work/bot-work-types'
import type { RpcContext } from '../../runtime/rpc/core'
import { BOT_ITEMS_OWNER_METHODS } from '../../runtime/rpc/methods/bots/items/owner-methods'
import type { BotItemBotActor } from './bot-items-input'
import { LinkedWorkerStates } from './bot-items-linked-worker-states'
import { BotItemsHost } from './bot-items-runtime'
import { BotItemsStore } from './bot-items-store'

const AGENT: BotItemBotActor = { kind: 'bot', botId: 'bot-1', chatId: 'chat-1' }
const BOT: Bot = makeTestBot({ id: 'bot-1' })

const stores: BotItemsStore[] = []
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  stores.splice(0).forEach((store) => store.dispose())
})

function seedOpenItemsWithLinks(count: number): { store: BotItemsStore; refs: string[] } {
  const store = BotItemsStore.open(':memory:')
  stores.push(store)
  const refs: string[] = []
  for (let i = 0; i < count; i++) {
    const ref = `ctx_${i}`
    refs.push(ref)
    store.add(
      {
        ownerBotId: 'bot-1',
        chatId: 'chat-1',
        source: { kind: 'home', title: null },
        title: `Open item ${i}`,
        status: 'working',
        links: [{ kind: 'dispatch', ref }]
      },
      AGENT,
      1_800_000_000_000 + i
    )
  }
  return { store, refs }
}

function makeHost(store: BotItemsStore): BotItemsHost {
  const fakeDb = {}
  return new BotItemsHost({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests spy on LinkedWorkerStates.readStates and workerPr directly.
    workRuntime: { getOrchestrationDb: () => fakeDb } as never,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test host wraps the in-memory store directly.
    db: { items: () => store as never, dispose: async () => {} },
    bots: () => [BOT],
    githubCache: () => ({ pr: {}, issue: {} }),
    automations: () => [],
    chatTitle: () => 'Home Chat',
    chatExists: () => true,
    chatRoot: (id) => id,
    threadChats: () => [],
    automationRunChat: () => false,
    notify: () => {},
    sendMail: async () => true
  })
}

async function callOwnerList(
  host: BotItemsHost,
  rawParams: Record<string, unknown>,
  signal?: AbortSignal
): Promise<BotItemsListRead> {
  const method = BOT_ITEMS_OWNER_METHODS.find((entry) => entry.name === 'bots.items.owner.list')!
  const params = method.params.parse(rawParams)
  const context = {
    signal,
    runtime: {
      bots: { assertEnabled: () => {}, list: () => [BOT] },
      botItems: host,
      getOrchestrationDb: () => null
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handler reads only these context fields.
  return (await method.handler(params, context as unknown as RpcContext)) as BotItemsListRead
}

function workerForRef(ref: string): BotWorkWorker {
  return {
    dispatchId: `${ref}_latest`,
    taskId: `task_${ref}`,
    title: `Title ${ref}`,
    agent: 'codex',
    state: 'completed',
    stopped: false,
    startFailed: false,
    host: 'local',
    hostName: null,
    worktreeId: `repo::/${ref}`,
    startedAt: 100,
    settledAt: 200
  }
}

function prForRef(ref: string, number: number): BotItemPullRequest {
  return {
    shown: true,
    ref: `stablyai/orca#${number}`,
    number,
    url: `https://github.com/stablyai/orca/pull/${number}`,
    state: 'open',
    checks: 'success',
    review: null,
    title: `PR ${ref}`,
    checkedAt: 1_000,
    worktreeId: `repo::/${ref}`
  }
}

function snapshot(ids: readonly string[], body: string | null = null) {
  const report = { subject: 'Done', body }
  return {
    states: new Map(ids.map((id) => [id, { worker: workerForRef(id), report }])),
    keep: () => {},
    stale: async () => false
  }
}

function spyProbes(join: BotItemLinkJoin) {
  return vi.spyOn(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: intercept only workspace PR reads.
    join as unknown as { workerPr: (worker: BotWorkWorker) => Promise<BotItemPullRequest | null> },
    'workerPr'
  )
}

describe('bots.items.owner.list bounded worker enrichment contract', () => {
  it.each([10, 100])(
    'caps PR probes at <=6, coalesces concurrent reads, stops all work past 6s, and preserves partial worker states for %i open items',
    async (count) => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
      const { store } = seedOpenItemsWithLinks(count)
      const host = makeHost(store)

      const snapshots = vi
        .spyOn(LinkedWorkerStates.prototype, 'readStates')
        .mockImplementation(async (ids) => snapshot(ids))

      let activePr = 0
      let peakPr = 0
      let startedPr = 0
      const stalled = Promise.withResolvers<void>()
      let stallMode = false
      spyProbes(host.join).mockImplementation(async (worker) => {
        startedPr += 1
        activePr += 1
        peakPr = Math.max(peakPr, activePr)
        const number = startedPr
        await (stallMode && number > 2 ? stalled.promise : Promise.resolve())
        activePr--
        return prForRef(worker.dispatchId, number)
      })

      const list = () => callOwnerList(host, { botId: 'bot-1', summary: true })
      const [firstHealthy, secondHealthy] = await Promise.all([list(), list()])
      expect(firstHealthy.items).toHaveLength(count)
      expect(secondHealthy.items).toHaveLength(count)
      expect('workersTimedOut' in firstHealthy).toBe(false)
      expect(snapshots).toHaveBeenCalledOnce()
      expect(snapshots.mock.calls[0]?.[2]).toBe(false)
      expect(peakPr).toBe(6)
      expect(startedPr).toBe(count)

      snapshots.mockClear()
      peakPr = 0
      startedPr = 0
      stallMode = true

      const timedOutCall = list()
      await vi.advanceTimersByTimeAsync(6_000)
      const timedOut = BotItemsListReadSchema.parse(await timedOutCall)

      expect(timedOut.workersTimedOut).toBe(true)
      expect(timedOut.items).toHaveLength(count)
      expect(timedOut.counts.working).toBe(count)
      expect(peakPr).toBe(6)

      let preservedPrs = 0
      for (const item of timedOut.items) {
        const link = item.links[0]
        expect(link?.kind).toBe('dispatch')
        if (link?.kind === 'dispatch') {
          expect(link.state).toBe('completed')
          expect(link.latest).toBe(`${link.ref}_latest`)
          expect(link.title).toBe(`Title ${link.ref}`)
          expect(link.report).toEqual({ subject: 'Done', body: null })
          if (link.pr !== null) {
            preservedPrs += 1
          }
        }
      }
      expect(preservedPrs).toBe(2)
      expect(timedOut.unresolvedPrRefs).toHaveLength(count - 2)

      stalled.resolve()
      await drain()
      expect(startedPr).toBe(8)
      expect(snapshots).toHaveBeenCalledOnce()

      const merged = await loadBotItemsList(async () => timedOut, firstHealthy, {
        whole: true,
        parts: [],
        more: false
      })
      expect('workersTimedOut' in merged).toBe(false)
      expect(merged.items).toHaveLength(count)
      for (const item of merged.items) {
        const link = item.links[0]
        expect(link?.kind === 'dispatch' && link.pr !== null).toBe(true)
      }

      stallMode = false
      const recovered = await list()
      expect('workersTimedOut' in recovered).toBe(false)
      expect(
        recovered.items.every(
          (item) => item.links[0]?.kind === 'dispatch' && item.links[0].pr !== null
        )
      ).toBe(true)
    }
  )

  it('bounds snapshot timeout at 6s, skips linkless/needsYouOnly joins, preserves non-summary full body, and honors context.signal', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    const { store } = seedOpenItemsWithLinks(10)
    const host = makeHost(store)

    const heldSnapshot =
      Promise.withResolvers<Awaited<ReturnType<LinkedWorkerStates['readStates']>>>()
    const snapshots = vi
      .spyOn(LinkedWorkerStates.prototype, 'readStates')
      .mockReturnValueOnce(heldSnapshot.promise)
    const probes = spyProbes(host.join).mockResolvedValue(null)

    const pending = callOwnerList(host, { botId: 'bot-1', summary: true })
    await vi.advanceTimersByTimeAsync(6_000)
    const timedOut = await pending
    expect(timedOut.workersTimedOut).toBe(true)
    expect(timedOut.unresolvedWorkerRefs).toHaveLength(10)
    expect(timedOut.items[0]?.links[0]).toMatchObject({ kind: 'dispatch', state: 'unknown' })

    heldSnapshot.resolve(snapshot([]))
    await new Promise((resolve) => setImmediate(resolve))
    expect(snapshots).toHaveBeenCalledOnce()
    expect(probes).not.toHaveBeenCalled()
    await callOwnerList(host, { botId: 'bot-1', summary: true, needsYouOnly: true })
    expect(snapshots).toHaveBeenCalledOnce()
    snapshots.mockImplementationOnce(async (ids) => snapshot(ids, 'COMPLETE_BODY'))
    const full = await callOwnerList(host, { botId: 'bot-1', summary: false })
    expect(snapshots.mock.calls[1]?.[2]).toBe(true)
    expect('workersTimedOut' in full).toBe(false)
    expect(full.items[0]?.links[0]).toMatchObject({
      kind: 'dispatch',
      report: { subject: 'Done', body: 'COMPLETE_BODY' }
    })

    const abortController = new AbortController()
    abortController.abort(new Error('navigation_aborted'))
    await expect(
      callOwnerList(host, { botId: 'bot-1', summary: true }, abortController.signal)
    ).rejects.toThrow('navigation_aborted')
  })
})

// #87559: expired lists used to start more reader batches and displace complete reports.
async function drain() {
  for (let i = 0; i < 3; i++) {
    await new Promise((resolve) => setImmediate(resolve))
  }
}

function workers(count: number) {
  const db = new OrchestrationDb(':memory:')
  const ids = Array.from({ length: count }, () => {
    const task = db.tasks.createTask({ runId: 'run_legacy_local', spec: 'Work' })
    const { dispatch } = db.workerStarts.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: 10,
      taskId: task.id,
      startOptions: { agent: 'codex' }
    })
    db.dispatchCompletion.failDispatch(dispatch.id, 'exit', { workerProcessExited: true })
    db.taskStatus.updateTaskStatus(task.id, 'failed', '{"subject":"done","body":"full"}')
    return dispatch.id
  })
  const join = new BotItemLinkJoin(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these workers have no live terminals.
    { getOrchestrationDb: () => db, getOrchestrationFleetAgentStatusSnapshot: () => [] } as never,
    () => ({ pr: {}, issue: {} })
  )
  db.workerStatusListener = (id) => join.workersWritten(id ? [id] : [])
  return { db, ids, join }
}

it.each([10, 100])(
  'stops after held lineage unless another subscriber needs the %i workers',
  async (count) => {
    const { db, ids, join } = workers(count)
    try {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
      const reader = orchestrationReader()
      const read = reader.read.bind(reader)
      let gate = Promise.withResolvers<void>()
      const calls = vi
        .spyOn(reader, 'read')
        .mockImplementation(async (connection, name, args, signal) => {
          if (name === 'workerLineageRows') {
            await gate.promise
          }
          return read(connection, name, args, signal)
        })
      const keep = vi.spyOn(LinkedWorkerKeepQueue.prototype, 'enqueue')
      const list = () => join.readLinkedWorkers(ids, { ownerList: true })
      const expired = list()
      await vi.advanceTimersByTimeAsync(6000)
      expect((await expired).size).toBe(0)
      gate.resolve()
      await drain()
      expect.soft(calls.mock.calls.map(([, name]) => name)).toEqual(['workerLineageRows'])
      expect.soft(keep).not.toHaveBeenCalled()
      gate = Promise.withResolvers<void>()
      const detail = join.readLinkedWorkers(ids, { ownerDetail: true })
      const live = list()
      await vi.advanceTimersByTimeAsync(4000)
      expect((await detail).size).toBe(0)
      gate.resolve()
      expect((await live).size).toBe(count)
      await drain()
      expect(calls.mock.calls.filter(([, name]) => name === 'workerLineageRows')).toHaveLength(2)
    } finally {
      db.close()
    }
  }
)

it.each([10, 100])(
  'keeps complete reports across overlapping compact reads of %i workers',
  async (count) => {
    const calls = vi.spyOn(orchestrationReader(), 'read')
    for (const concurrent of [false, true]) {
      const { db, ids, join } = workers(count)
      try {
        const compact = () => join.readLinkedWorkers(ids, { ownerList: true })
        const full = () => join.readLinkedWorkers(ids)
        if (concurrent) {
          await Promise.all([full(), compact()])
        } else {
          await compact()
          await full()
          await compact()
        }
        await drain()
        calls.mockClear()
        expect((await full()).get(ids[0]!)?.report?.body).toBe('full')
        const fetched = calls.mock.calls.flatMap(([, , args]) =>
          'reportDispatchIds' in args ? args.reportDispatchIds : []
        )
        expect.soft(fetched.length).toBe(0)
        db.taskStatus.updateTaskStatus(
          db.dispatches.getDispatchContextById(ids[0]!)!.task_id,
          'failed',
          '{"subject":"done","body":"edit"}'
        )
        await compact()
        await drain()
        expect((await full()).get(ids[0]!)?.report?.body).toBe('edit')
        await drain()
      } finally {
        db.close()
      }
    }
  }
)

it.each([100, 1000])('indexes %i prior Closed links at most once per refresh', async (count) => {
  let visits = 0
  const items = Array.from({ length: count }, (_, i) => {
    const ref = String(i)
    const { title, startedAt, settledAt, host } = workerForRef(ref)
    const links = [
      {
        title,
        startedAt,
        settledAt,
        host,
        kind: 'dispatch' as const,
        state: 'completed' as const,
        ref,
        latest: ref,
        report: null,
        reason: null,
        pr: null
      }
    ]
    const iterate = links[Symbol.iterator].bind(links)
    links[Symbol.iterator] = () => {
      visits++
      return iterate()
    }
    return makeTestBotItem(i, { status: 'done', links })
  })
  for (const timeout of [false, true]) {
    visits = 0
    let offset = 0
    const result = await loadBotItemsList(
      async () => {
        const page = items.slice(offset, offset + 50)
        offset += 50
        return {
          items: page,
          counts: {},
          seenEventId: 'e10',
          nextClosedCursor: offset < count ? `1:${offset}` : undefined,
          ...(timeout
            ? {
                workersTimedOut: true as const,
                unresolvedPrRefs: page.map((item) => String(item.number))
              }
            : {})
        }
      },
      { items, counts: {}, seenEventId: 'e10' },
      { whole: true, more: false, parts: [] },
      { pageUnmoved: true }
    )
    expect(result.items).toHaveLength(count)
    expect(visits).toBe(timeout ? count : 0)
  }
})

it('retains finished PRs on stale retry and leaves two slots for detail', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  const { store, refs } = seedOpenItemsWithLinks(10)
  const { join } = makeHost(store)
  let attempt = 0
  const keep = vi.fn()
  vi.spyOn(LinkedWorkerStates.prototype, 'readStates').mockImplementation(async (ids) => {
    attempt++
    return {
      ...snapshot(ids),
      keep,
      stale: async () => attempt === 1
    }
  })
  const gate = Promise.withResolvers<void>()
  let stalled = 0
  spyProbes(join).mockImplementation(async (worker) => {
    if (attempt === 2) {
      stalled++
      await gate.promise
    }
    return prForRef(worker.dispatchId, 1)
  })
  const pending = join.readLinkedWorkers(refs, { ownerList: true })
  await vi.advanceTimersByTimeAsync(6000)
  const reads = await pending
  await drain()
  expect.soft([...reads.values()].filter((read) => read.pr)).toHaveLength(10)
  expect.soft(keep).not.toHaveBeenCalled()
  expect.soft(stalled).toBe(6)
  const detail = join.readLinkedWorkers(['a', 'b'], { ownerDetail: true })
  await vi.advanceTimersByTimeAsync(4000)
  expect((await detail).size).toBe(2)
  gate.resolve()
  await drain()
})
