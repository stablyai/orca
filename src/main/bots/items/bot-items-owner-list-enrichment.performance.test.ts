import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { makeTestBotItem } from '#shared/bots/items/bot-item.test-fixture'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import {
  orchestrationReader,
  OrchestrationReaderClient
} from '../../runtime/orchestration/db/reader-worker/orchestration-reader-client'
import { BotItemLinkJoin } from './bot-items-link-join'
import { BotItemsListReadSchema, type BotItemsListRead } from '#shared/bots/items/bot-item-schema'
import { loadBotItemsList } from '#shared/bots/items/bot-items-list-load'
import type { BotItemPullRequest } from '#shared/bots/items/bot-items'
import { makeTestBot } from '../core/bot.test-fixture'
import type { BotWorkWorker } from '../work/bot-work-types'
import type { RpcContext } from '../../runtime/rpc/core'
import { BOT_ITEMS_OWNER_METHODS } from '../../runtime/rpc/methods/bots/items/owner-methods'
import { LinkedWorkerStates } from './bot-items-linked-worker-states'
import { BotItemsHost } from './bot-items-runtime'
import { BotItemsStore } from './bot-items-store'

const wholeList = { whole: true, more: false, parts: [] }
const BOT = makeTestBot({ id: 'bot-1' })
beforeEach(() => void vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] }))
afterEach(() => void (vi.useRealTimers(), vi.restoreAllMocks()))
function makeHost(count: number): BotItemsHost {
  const store = BotItemsStore.open(':memory:')
  onTestFinished(() => store.dispose())
  for (let i = 0; i < count; i++) {
    store.add(
      {
        ownerBotId: 'bot-1',
        chatId: 'chat-1',
        source: { kind: 'home', title: null },
        title: `Open item ${i}`,
        status: 'working',
        links: [{ kind: 'dispatch', ref: `ctx_${i}` }]
      },
      { kind: 'bot', botId: 'bot-1', chatId: 'chat-1' },
      1_800_000_000_000 + i
    )
  }
  return new BotItemsHost({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests spy on LinkedWorkerStates.readStates and workerPr directly.
    workRuntime: { getOrchestrationDb: () => store } as never,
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
  rawParams: Record<string, unknown> = {},
  signal?: AbortSignal
): Promise<BotItemsListRead> {
  const method = BOT_ITEMS_OWNER_METHODS.find((m) => m.name === 'bots.items.owner.list')!
  const params = method.params.parse({ botId: 'bot-1', summary: true, ...rawParams })
  const runtime = {
    bots: { assertEnabled: () => {}, list: () => [BOT] },
    botItems: host,
    getOrchestrationDb: () => null
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handler reads only these context fields.
  return (await method.handler(params, {
    signal,
    runtime
  } as unknown as RpcContext)) as BotItemsListRead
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
function openPr(number: number): BotItemPullRequest {
  return {
    shown: true,
    ref: `stablyai/orca#${number}`,
    number,
    url: `https://github.com/stablyai/orca/pull/${number}`,
    state: 'open',
    checks: 'success',
    review: null,
    checkedAt: 1_000
  }
}
function snapshot(ids: readonly string[], body: string | null = null) {
  const report = { subject: 'Done', body }
  return {
    states: new Map(ids.map((id) => [id, { worker: workerForRef(id), report }])),
    keep: () => {},
    publish: () => false,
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
    'shares six probes and returns partial results at the deadline for %i items',
    async (count) => {
      const host = makeHost(count)
      const snapshots = vi
        .spyOn(LinkedWorkerStates.prototype, 'readStates')
        .mockImplementation(async (ids) => snapshot(ids))
      let [activePr, peakPr, startedPr] = [0, 0, 0]
      const stalled = Promise.withResolvers<void>()
      let stallMode = false
      spyProbes(host.join).mockImplementation(async () => {
        const number = ++startedPr
        peakPr = Math.max(peakPr, ++activePr)
        await (stallMode && number > 2 ? stalled.promise : Promise.resolve())
        activePr--
        return openPr(number)
      })
      const list = () => callOwnerList(host)
      const [firstHealthy, secondHealthy] = await Promise.all([list(), list()])
      expect(snapshots).toHaveBeenCalledOnce()
      expect(snapshots.mock.calls[0]?.[2]).toBe(false)
      expect(peakPr).toBe(6)
      expect(startedPr).toBe(count)
      snapshots.mockClear()
      peakPr = startedPr = 0
      stallMode = true
      const timedOutCall = list()
      await vi.advanceTimersByTimeAsync(6_000)
      const timedOut = BotItemsListReadSchema.parse(await timedOutCall)
      expect(timedOut.workersTimedOut).toBe(true)
      expect(timedOut.counts.working).toBe(count)
      expect(peakPr).toBe(6)
      const links = timedOut.items.map((item) => item.links[0])
      expect(links).toHaveLength(count)
      for (const link of links) {
        expect(link?.kind).toBe('dispatch')
        if (link?.kind === 'dispatch') {
          expect(link.state).toBe('completed')
          expect(link.latest).toBe(`${link.ref}_latest`)
          expect(link.title).toBe(`Title ${link.ref}`)
          expect(link.report).toEqual({ subject: 'Done', body: null })
        }
      }
      expect(links.filter((link) => link?.kind === 'dispatch' && link.pr)).toHaveLength(2)
      expect(timedOut.unresolvedPrRefs).toHaveLength(count - 2)
      stalled.resolve()
      await drain()
      expect(startedPr).toBe(8)
      expect(snapshots).toHaveBeenCalledOnce()
      const merged = await loadBotItemsList(async () => timedOut, firstHealthy, wholeList)
      stallMode = false
      for (const page of [firstHealthy, secondHealthy, merged, await list()]) {
        expect('workersTimedOut' in page).toBe(false)
        expect(
          page.items.filter(({ links: [link] }) => link?.kind === 'dispatch' && link.pr)
        ).toHaveLength(count)
      }
    }
  )
  it('bounds snapshot timeout at 6s, skips linkless/needsYouOnly joins, preserves non-summary full body, and honors context.signal', async () => {
    const host = makeHost(10)
    const heldSnapshot = Promise.withResolvers<ReturnType<typeof snapshot>>()
    const snapshots = vi
      .spyOn(LinkedWorkerStates.prototype, 'readStates')
      .mockReturnValueOnce(heldSnapshot.promise)
    const probes = spyProbes(host.join).mockResolvedValue(null)
    const pending = callOwnerList(host)
    await vi.advanceTimersByTimeAsync(6_000)
    const timedOut = await pending
    expect(timedOut.workersTimedOut).toBe(true)
    expect(timedOut.unresolvedWorkerRefs).toHaveLength(10)
    expect(timedOut.items[0]?.links[0]).toMatchObject({ kind: 'dispatch', state: 'unknown' })
    heldSnapshot.resolve(snapshot([]))
    await drain()
    expect(snapshots).toHaveBeenCalledOnce()
    expect(probes).not.toHaveBeenCalled()
    await callOwnerList(host, { needsYouOnly: true })
    expect(snapshots).toHaveBeenCalledOnce()
    snapshots.mockImplementationOnce(async (ids) => snapshot(ids, 'COMPLETE_BODY'))
    const full = await callOwnerList(host, { summary: false })
    expect(snapshots.mock.calls[1]?.[2]).toBe(true)
    expect('workersTimedOut' in full).toBe(false)
    expect(full.items[0]?.links[0]).toMatchObject({
      kind: 'dispatch',
      report: { subject: 'Done', body: 'COMPLETE_BODY' }
    })
    const signal = AbortSignal.abort(new Error('navigation_aborted'))
    await expect(callOwnerList(host, {}, signal)).rejects.toThrow('navigation_aborted')
  })
})

// #87559: repeated timeouts restarted slow reads and overlapping summaries displaced complete reports.
async function drain() {
  for (let i = 0; i < 3; i++) {
    await new Promise((resolve) => setImmediate(resolve))
  }
}
function workers(count: number) {
  const db = new OrchestrationDb(':memory:')
  onTestFinished(() => db.close())
  const creator = { kind: 'system' } as const
  const startOptions = { agent: 'codex' } as const
  const start = () => {
    const taskId = db.tasks.createTask({ runId: 'run_legacy_local', spec: 'Work' }).id
    const options = { creator, maxDepth: 10, startOptions, taskId }
    return db.workerStarts.createStartingWorkerDispatch(options).dispatch
  }
  const settle = (id: string) =>
    db.dispatchCompletion.failDispatch(id, 'exit', { workerProcessExited: true })
  const ids = Array.from({ length: count }, () => {
    const { id, task_id: task } = start()
    settle(id)
    db.taskStatus.updateTaskStatus(task, 'failed', '{"subject":"done","body":"full"}')
    return id
  })
  db.db.prepare("UPDATE worker_dispatches SET worktree_id = 'repo::/' || dispatch_id").run()
  const join = new BotItemLinkJoin(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these workers have no live terminals.
    {
      parts: {},
      getOrchestrationDb: () => db,
      getOrchestrationFleetAgentStatusSnapshot: () => []
    } as never,
    () => ({ pr: {}, issue: {} })
  )
  db.workerStatusListener = (id) => join.workersWritten(id ? [id] : [])
  const edit = (id: string, subject = 'done') => {
    const task = db.dispatches.getDispatchContextById(id)!.task_id
    db.taskStatus.updateTaskStatus(task, 'failed', JSON.stringify({ subject, body: 'edit' }))
  }
  return { ids, join, edit, start, settle, db }
}

it.each([10, 100])(
  'warms %i workers once through ten refreshes during a 20s snapshot',
  async (count) => {
    const { ids, join, edit, start, settle, db } = workers(count + 1)
    const other = ids.pop()!
    const reader = orchestrationReader()
    const read = reader.read.bind(reader)
    let gate = Promise.withResolvers<void>()
    const admitting = Promise.withResolvers<void>()
    const prints = Promise.withResolvers<void>()
    const lineage: string[] = []
    const reports: string[] = []
    const calls = vi
      .spyOn(reader, 'read')
      .mockImplementation(async (connection, name, args, signal) => {
        if (name === 'linkedWorkerPrints') {
          admitting.resolve()
          await prints.promise
        }
        if ('reportDispatchIds' in args) {
          reports.push(...args.reportDispatchIds)
        }
        if (name === 'workerLineageRows' && 'dispatchIds' in args) {
          lineage.push(...args.dispatchIds)
          await gate.promise
        }
        return read(connection, name, args, signal)
      })
    const probes = spyProbes(join).mockResolvedValue(null)
    const list = (signal?: AbortSignal) => join.readLinkedWorkers(ids, { ownerList: true, signal })
    const caller = new AbortController()
    const aborted = list(caller.signal)
    await drain()
    caller.abort(new Error('left'))
    await expect(aborted).rejects.toThrow('left')
    gate.resolve()
    await drain()
    expect(calls.mock.calls.map(([, name]) => name)).toEqual(['workerLineageRows'])
    gate = Promise.withResolvers<void>()
    lineage.length = 0
    const timeout = async () => {
      const slow = list()
      await vi.advanceTimersByTimeAsync(6100)
      expect((await slow).size).toBe(0)
    }
    await timeout()
    gate.resolve()
    await admitting.promise
    gate = prints
    const refreshes = [join.readLinkedWorkers(ids, { ownerDetail: true })]
    for (let i = 0; i < 9; i++) {
      refreshes.push(list())
      await vi.advanceTimersByTimeAsync(800)
    }
    await vi.advanceTimersByTimeAsync(6700)
    expect((await Promise.all(refreshes)).every((rows) => !rows.size)).toBe(true)
    prints.resolve()
    await drain()
    expect(probes).not.toHaveBeenCalled()
    expect([...(await list()).values()].filter((row) => row.worker)).toHaveLength(count)
    expect.soft(reports, 'split stall').toEqual(ids)
    expect.soft(lineage).toEqual(ids)
    const live = start().id
    db.db.prepare("UPDATE dispatch_contexts SET status = 'dispatched' WHERE id = ?").run(live)
    gate = Promise.withResolvers<void>()
    lineage.length = 0
    const pending = join.readLinkedWorkers([live], { ownerList: true })
    await drain()
    db.dispatchCompletion.recordHeartbeat(live, new Date().toISOString())
    gate.resolve()
    expect((await pending).get(live)?.worker?.dispatchId).toBe(live)
    expect(lineage).toEqual([live])
    let running = ''
    for (const id of [other, ids[0]!]) {
      for (let i = 0; i < 4; i++) {
        join.workersWritten(ids)
        gate = Promise.withResolvers<void>()
        lineage.length = reports.length = 0
        await timeout()
        if (id === other && i === 0) {
          running = start().id
        } else if (id === other && i === 1) {
          settle(running)
        } else {
          edit(id, String(i))
        }
        const next = list()
        gate.resolve()
        const rows = await next
        expect(rows.size).toBe(count)
        expect(rows.get(ids[0]!)?.report?.subject).toBe(id === other ? 'done' : String(i))
        const expected = id === other ? ids : [...ids, id]
        expect.soft(lineage, String(i)).toEqual(expected)
        expect.soft(reports, String(i)).toEqual(expected)
        await drain()
      }
    }
  }
)
it('suppresses stale and unbound idle during a stalled PR read', async () => {
  const { ids, join } = workers(2)
  const edge = join.phases.notifier(() => null, vi.fn())
  const held = Promise.withResolvers<null>()
  const started = Promise.withResolvers<void>()
  let stall = false
  spyProbes(join).mockImplementation((worker) => {
    Object.assign(worker, { state: 'working', phaseKey: worker.dispatchId, turnEnded: true })
    if (stall && worker.dispatchId === ids[0]) {
      edge(worker.dispatchId, null, true)
    } else if (stall) {
      started.resolve()
    }
    return stall ? held.promise : Promise.resolve(null)
  })
  await join.readLinkedWorkers([ids[0]!], { ownerList: true })
  stall = true
  const list = join.readLinkedWorkers(ids, { ownerList: true })
  await started.promise
  await vi.advanceTimersByTimeAsync(6000)
  const timedOut = await list
  expect(timedOut.get(ids[0]!)?.worker?.turnEnded).toBe(false)
  expect(timedOut.get(ids[1]!)?.worker?.turnEnded).toBe(false)
  stall = false
  held.resolve(null)
  const healthy = await join.readLinkedWorkers(ids, { ownerList: true })
  expect(healthy.get(ids[1]!)?.worker?.turnEnded).toBe(true)
})
it('marks dropped rows unresolved past the list retry budget', async () => {
  const { ids, join } = workers(1)
  const onDeadlineExpired = vi.fn()
  spyProbes(join).mockImplementation(async () => {
    vi.advanceTimersByTime(2500)
    join.workersWritten(ids)
    return null
  })
  expect((await join.readLinkedWorkers(ids, { ownerList: true, onDeadlineExpired })).size).toBe(0)
  expect(onDeadlineExpired).toHaveBeenCalledWith({ unresolvedWorkerRefs: ids })
})
it('reuses finished snapshots through five list timeouts on one checkout', async () => {
  const { ids, join } = workers(100)
  const held = Promise.withResolvers<null>()
  spyProbes(join).mockResolvedValue(null).mockReturnValueOnce(held.promise)
  const calls = vi.spyOn(orchestrationReader(), 'read')
  for (let i = 0; i < 5; i++) {
    const list = join.readLinkedWorkers(ids, { ownerList: true })
    await vi.advanceTimersByTimeAsync(6000)
    expect((await list).size).toBe(100)
    await drain()
  }
  expect(calls.mock.calls.filter(([, name]) => name === 'workerLineageRows')).toHaveLength(1)
  held.resolve(null)
})
it.each(['expiry', 'abort'])('withdraws a queued fingerprint check on %s', async (reason) => {
  const { ids, join } = workers(1)
  const postMessage = vi.fn()
  const terminate = async () => 0
  const worker = Object.assign(new EventEmitter(), { postMessage, unref() {}, terminate })
  const reader = new OrchestrationReaderClient(() => worker)
  onTestFinished(() => reader.dispose())
  await join.readLinkedWorkers(ids, { pullRequests: false })
  await drain()
  const held = reader.readFile('held', 'linkedWorkerPrints', { kept: [] })
  spyProbes(join).mockImplementation(async () => {
    join.workersWritten(['other'])
    return null
  })
  const queued = vi
    .spyOn(orchestrationReader(), 'read')
    .mockImplementation((_, name, args, signal) => reader.readFile('held', name, args, signal))
  const caller = new AbortController()
  const list = join.readLinkedWorkers(ids, { ownerList: true, signal: caller.signal })
  if (reason === 'abort') {
    await drain()
    caller.abort(new Error('left'))
    await expect(list).rejects.toThrow('left')
  } else {
    await vi.advanceTimersByTimeAsync(6000)
    await list
  }
  expect(queued.mock.calls.map(([, name]) => name)).toEqual(['linkedWorkerPrints'])
  worker.emit('message', { id: postMessage.mock.calls[0]![0].id, ok: true, value: new Map() })
  await held
  expect(postMessage).toHaveBeenCalledOnce()
})
it.each([10, 100])(
  'keeps complete reports across overlapping compact reads of %i workers',
  async (count) => {
    const calls = vi.spyOn(orchestrationReader(), 'read')
    for (const order of ['serial', 'parallel', 'compact-first', 'full-edit', 'compact-notice']) {
      const { edit, ids, join } = workers(count + 1)
      const other = ids.pop()!
      const compact = () => join.readLinkedWorkers(ids, { ownerList: true })
      const full = () => join.readLinkedWorkers(ids)
      if (order === 'full-edit') {
        await full()
        edit(other)
        await compact()
      } else if (order === 'compact-notice' || order === 'compact-first') {
        const held = Promise.withResolvers<null>()
        spyProbes(join).mockResolvedValue(null).mockReturnValueOnce(held.promise)
        const pending = order === 'compact-first' ? full() : compact()
        await drain()
        if (order === 'compact-first') {
          await compact()
          await drain()
        } else {
          join.workersWritten([other])
          await full()
        }
        held.resolve(null)
        await pending
      } else if (order === 'parallel') {
        await Promise.all([full(), compact()])
      } else {
        await compact()
        await full()
        await compact()
      }
      await drain()
      calls.mockClear()
      expect((await full()).get(ids[0]!)?.report?.body).toBe('full')
      const fetched = () =>
        calls.mock.calls.flatMap(([, , args]) =>
          'reportDispatchIds' in args ? args.reportDispatchIds : []
        )
      expect.soft(fetched().length, order).toBe(0)
      edit(ids[0]!)
      await compact()
      await drain()
      calls.mockClear()
      expect((await full()).get(ids[0]!)?.report?.body).toBe('edit')
      expect(fetched()).toEqual([ids[0]])
      await drain()
    }
  }
)
it.each([100, 1000])('indexes %i prior Closed links at most once per refresh', async (count) => {
  let visits = 0
  const { join } = workers(0)
  const items = Array.from({ length: count }, (_, i) => {
    const ref = String(i)
    const link = { kind: 'dispatch' as const, ref, itemUid: ref, addedEvent: 1 }
    const links = [join.linkView(link, { worker: workerForRef(ref), pr: null, report: null })]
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
          workersTimedOut: timeout ? (true as const) : undefined,
          unresolvedPrRefs: timeout ? page.map((item) => String(item.number)) : undefined
        }
      },
      { items, counts: {}, seenEventId: 'e10' },
      wholeList,
      { pageUnmoved: true }
    )
    expect(result.items).toHaveLength(count)
    expect(visits).toBe(timeout ? count : 0)
  }
})
it('retains finished PRs on stale retry and leaves two slots for detail', async () => {
  const { ids: refs, join } = workers(10)
  const keep = vi.fn()
  let attempt = 0
  vi.spyOn(LinkedWorkerStates.prototype, 'readStates').mockImplementation(async (ids) => {
    attempt++
    return { ...snapshot(ids), keep, stale: async () => attempt === 1 }
  })
  const gate = Promise.withResolvers<void>()
  let stalled = 0
  spyProbes(join).mockImplementation(async () => {
    if (attempt === 2) {
      stalled++
      await gate.promise
    }
    return openPr(1)
  })
  const pending = join.readLinkedWorkers(refs, { ownerList: true })
  await vi.advanceTimersByTimeAsync(6000)
  const reads = await pending
  await drain()
  expect.soft([...reads.values()].filter((read) => read.pr)).toHaveLength(10)
  expect(keep).toHaveBeenCalledOnce()
  expect.soft(stalled).toBe(6)
  const detail = join.readLinkedWorkers(['a', 'b'], { ownerDetail: true })
  await vi.advanceTimersByTimeAsync(4000)
  expect((await detail).size).toBe(2)
  gate.resolve()
  await drain()
})
