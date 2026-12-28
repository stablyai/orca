import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { batchReadDispatchResults } from '../../runtime/orchestration/db/dispatch-context/batch-worker-lineage'
import { encodeTurnFailureResult } from '../../runtime/orchestration/db/dispatch-context/dispatch-worker-result'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { orchestrationReader } from '../../runtime/orchestration/db/reader-worker/orchestration-reader-client'
import {
  closeOrchestrationReader as closeReaderEntry,
  handleOrchestrationRead
} from '../../runtime/orchestration/db/reader-worker/orchestration-reader-entry'
import type { BotItemLinkView } from '../../../shared/bots/items/bot-items'
import type { BotWorkRuntime } from '../work/bot-work-runtime'
import type { BotWorkWorker } from '../work/bot-work-types'
import { ownerStatusShouldWake, readOwnerCloseInactiveWorkLinks } from './bot-item-passive-wake'
import { batchDispatchReports, taskReport } from './bot-items-linked-worker-print-reads'
import { LinkedWorkerStates } from './bot-items-linked-worker-states'
import { botItemWorkerRow } from '#shared/bots/items/bot-item-link-rows'
import { BotItemSchema } from '#shared/bots/items/bot-item-schema'
import { makeTestBotItem } from '#shared/bots/items/bot-item.test-fixture'
import { botItemHasLiveWake, isBotItemLive } from '#shared/bots/items/bot-items'
import { BotItemLinkJoin } from './bot-items-link-join'

it('preserves a resting follow-up across the item wire without settling its dispatch', () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: linkView receives the batched worker read directly.
  const join = new BotItemLinkJoin({} as never, () => ({ pr: {}, issue: {} }))
  const link = join.linkView(
    { itemUid: 'uid-1', kind: 'dispatch', ref: 'original', addedEvent: 1 },
    {
      worker: {
        dispatchId: 'follow-up',
        taskId: 'task',
        title: 'Check layout',
        agent: null,
        state: 'working',
        turnEnded: true,
        stopped: false,
        startFailed: false,
        host: 'local',
        hostName: null,
        worktreeId: null,
        startedAt: 1,
        settledAt: null
      },
      report: null,
      pr: null
    }
  )
  const item = BotItemSchema.parse(makeTestBotItem(1, { links: [link] }))
  const [worker] = item.links
  expect(isBotItemLive(item)).toBe(false)
  expect(botItemHasLiveWake(item)).toBe(true)
  expect(worker?.kind === 'dispatch' && botItemWorkerRow(worker)).toMatchObject({
    dispatchId: 'follow-up',
    state: 'running',
    idle: true
  })
})

it('matches a pr link to its cached PR when the repository casing differs', () => {
  const url = 'https://github.com/StablyAI/Orca/pull/42'
  const join = new BotItemLinkJoin(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: PR links read no worker state.
    {} as never,
    () => ({
      pr: {
        'repo:branch': {
          data: {
            number: 42,
            title: 'Fix parser',
            url,
            state: 'open',
            checksStatus: 'success',
            updatedAt: '2026-12-01T00:00:00Z',
            mergeable: 'MERGEABLE'
          },
          fetchedAt: 1_000
        }
      },
      issue: {}
    })
  )

  expect(
    join.linkView(
      { itemUid: 'item-1', kind: 'pr', ref: 'stablyai/orca#42', addedEvent: 1 },
      undefined
    )
  ).toMatchObject({
    kind: 'pr',
    ref: 'stablyai/orca#42',
    pr: { shown: true, url, state: 'open', title: 'Fix parser' }
  })
})

it('matches a www.github.com issue link to its cached issue', () => {
  const url = 'https://github.com/StablyAI/Orca/issues/42'
  const join = new BotItemLinkJoin(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: URL links read no worker state.
    {} as never,
    () => ({
      pr: {},
      issue: {
        'stablyai/orca#42': {
          data: {
            number: 42,
            title: 'Fix issue lookup',
            state: 'open',
            url,
            labels: []
          },
          fetchedAt: 1_000
        }
      }
    })
  )

  expect(
    join.linkView(
      {
        itemUid: 'item-1',
        kind: 'url',
        ref: 'https://www.github.com/stablyai/orca/issues/42#issuecomment-1',
        addedEvent: 1
      },
      undefined
    )
  ).toEqual({
    kind: 'url',
    ref: 'https://www.github.com/stablyai/orca/issues/42#issuecomment-1',
    issue: { title: 'Fix issue lookup', state: 'open' }
  })
})

describe('item worker links', () => {
  let db: OrchestrationDb
  beforeEach(() => {
    db = new OrchestrationDb(':memory:')
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    db.close()
  })

  function failedWorker(
    error: string,
    startOptions: { agent?: string } = { agent: 'codex' },
    database = db
  ): string {
    const task = database.tasks.createTask({ runId: 'run_legacy_local', spec: 'Polish the strip' })
    const { dispatch } = database.workerStarts.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: 10,
      taskId: task.id,
      startOptions
    })
    database.dispatchCompletion.failDispatch(dispatch.id, error, { workerProcessExited: true })
    return dispatch.id
  }

  function newJoin(): BotItemLinkJoin {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a worker with no terminal reads the DB and an empty status snapshot only.
    const runtime = {
      getOrchestrationDb: () => db,
      getOrchestrationFleetAgentStatusSnapshot: () => []
    } as unknown as BotWorkRuntime
    const join = new BotItemLinkJoin(runtime, () => ({ pr: {}, issue: {} }))
    db.workerStatusListener = (dispatchId, change) =>
      join.workersWritten(dispatchId === null ? [] : [dispatchId], change === 'deleted')
    return join
  }

  async function itemLink(
    dispatchId: string,
    join = newJoin()
  ): Promise<Extract<BotItemLinkView, { kind: 'dispatch' }>> {
    const reads = await join.readLinkedWorkers([dispatchId])
    const view = join.linkView(
      { itemUid: 'item', kind: 'dispatch', ref: dispatchId, addedEvent: 1 },
      reads.get(dispatchId)
    )
    if (view.kind !== 'dispatch') {
      throw new Error('expected a dispatch link')
    }
    return view
  }

  async function itemLinkKept(dispatchId: string, join: BotItemLinkJoin) {
    const link = await itemLink(dispatchId, join)
    for (let turn = 0; turn < 2; turn++) {
      await new Promise((resolve) => setImmediate(resolve))
    }
    return link
  }

  it.each([
    [true, 65_536, true],
    [false, 999_996, true],
    [false, 999_997, false]
  ] as const)(
    'keeps compact subjects and caches full reports within budget (guard=%s, body=%i)',
    async (guard, size, fits) => {
      const id = failedWorker('exit')
      const body = 'x'.repeat(size)
      db.taskStatus.updateTaskStatus(
        db.dispatches.getDispatchContextById(id)!.task_id,
        'failed',
        JSON.stringify({ subject: 'Done', body })
      )
      const join = newJoin()
      if (guard) {
        await join.readLinkedWorkers([id], { includeReports: false })
        for (let i = 0; i < 2; i++) {
          await new Promise((resolve) => setImmediate(resolve))
        }
      }
      const compact = async () =>
        (await join.readLinkedWorkers([id], { ownerDetail: true })).get(id)?.report
      expect(await compact()).toEqual({ subject: 'Done', body: null })
      for (let i = 0; i < 2; i++) {
        await new Promise((resolve) => setImmediate(resolve))
      }
      const reads = vi.spyOn(orchestrationReader(), 'read')
      const reportReads = () =>
        reads.mock.calls.filter(([, name]) => name === 'linkedWorkerReportsAndReasons').length
      expect(await compact()).toEqual({ subject: 'Done', body: null })
      expect(reportReads()).toBe(0)
      expect((await itemLink(id, join)).report).toEqual({ subject: 'Done', body })
      expect(reportReads()).toBe(1)
      reads.mockClear()
      expect((await itemLink(id, join)).report).toEqual({ subject: 'Done', body })
      expect(reportReads()).toBe(fits ? 0 : 1)
      reads.mockClear()
      expect(await compact()).toEqual({ subject: 'Done', body: null })
      expect(reportReads()).toBe(0)
      expect(join['states']['keptChars']).toBe(fits ? size + 4 : 4)
    }
  )

  it.each([10, 2001])(
    'limits presentation retries but still wakes for a follow-up after %i ms',
    async (elapsed) => {
      const ref = failedWorker('exit')
      const join = newJoin()
      await itemLinkKept(ref, join)
      let now = 0
      vi.spyOn(performance, 'now').mockImplementation(() => now)
      const original = LinkedWorkerStates.prototype.readStates
      const read = vi.spyOn(LinkedWorkerStates.prototype, 'readStates')
      read.mockImplementationOnce(async function (this: LinkedWorkerStates, ...args) {
        const result = await original.apply(this, args)
        const task = db.tasks.createTask({ runId: 'run_legacy_local', spec: 'Follow-up' })
        db.workerStarts.createStartingWorkerDispatch({
          creator: { kind: 'system' },
          maxDepth: 10,
          taskId: task.id,
          followUpOf: ref,
          startOptions: { agent: 'codex' }
        })
        now += elapsed
        return result
      })
      const links = [{ kind: 'dispatch', ref, itemUid: 'uid', addedEvent: 1 }] as const
      const inactiveWorkLinks = await readOwnerCloseInactiveWorkLinks(join, links)
      expect(
        ownerStatusShouldWake(
          { status: 'working', assigneeKind: null },
          { to: 'done', inactiveWorkLinks },
          'uid',
          false,
          false,
          () => links
        )
      ).toBe(true)
      read.mockClear().mockImplementation(async () => {
        now += elapsed
        return { states: new Map(), keep: () => {}, publish: () => false, stale: async () => true }
      })
      await join.readLinkedWorkers([ref], { ownerDetail: true })
      expect(read).toHaveBeenCalledTimes(elapsed < 2000 ? 2 : 1)
    }
  )

  it('shares a stalled cold read and warms finished workers after the caller expires', async () => {
    const refs = Array.from({ length: 20 }, () => failedWorker('exit'))
    const join = newJoin()
    const held = Promise.withResolvers<void>()
    const reader = orchestrationReader()
    const read = reader.read.bind(reader)
    const calls = vi.spyOn(reader, 'read').mockImplementation(async (connection, name, args) => {
      if (name === 'workerLineageRows') {
        await held.promise
      }
      return read(connection, name, args)
    })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    const expired = vi.fn()
    const options = { ownerDetail: true, deadlineMs: 200, onDeadlineExpired: expired }
    const first = join.readLinkedWorkers(refs, options)
    await vi.advanceTimersByTimeAsync(200)
    const fallback = await first
    expect(expired).toHaveBeenCalledOnce()
    expect(fallback.size).toBe(0)
    for (let i = 1; i < 20; i++) {
      const pending = join.readLinkedWorkers(refs, options)
      await vi.advanceTimersByTimeAsync(200)
      expect((await pending).size).toBe(0)
    }
    held.resolve()
    for (let turn = 0; turn < 3; turn++) {
      await new Promise((resolve) => setImmediate(resolve))
    }
    expect(fallback.size).toBe(0)
    expect((await join.readLinkedWorkers(refs, options)).size).toBe(20)
    expect(calls.mock.calls.filter(([, name]) => name === 'workerLineageRows')).toHaveLength(1)
  })

  function localWorker(dispatchId: string): BotWorkWorker {
    return {
      dispatchId,
      taskId: `task_${dispatchId}`,
      title: 'Worker',
      agent: 'codex',
      state: 'completed',
      stopped: false,
      startFailed: false,
      host: 'local',
      hostName: null,
      worktreeId: `repo::/${dispatchId}`,
      startedAt: 1,
      settledAt: 2
    }
  }

  function localJoin() {
    const join = newJoin()
    vi.spyOn(LinkedWorkerStates.prototype, 'readStates').mockImplementation(async (ids) => ({
      states: new Map(ids.map((id) => [id, { worker: localWorker(id), report: null }])),
      keep: () => {},
      publish: () => false,
      stale: async () => false
    }))
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    return join
  }

  it.each([10, 100])(
    'shares one freed slot across %i queued reads of one checkout',
    async (count) => {
      const join = localJoin()
      const budget = { cancel: new Set<() => void>(), isExpired: () => false }
      const slots = Array.from({ length: 8 }, () => Promise.withResolvers<null>())
      const held = slots.map((slot, i) =>
        join['detail'].probe(String(i), () => slot.promise, budget)
      )
      const pr = { shown: false, reason: 'server' } as const
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: settle the checkout on a separate turn.
      const target = join as unknown as { workerPr: () => Promise<typeof pr> }
      const probes = vi
        .spyOn(target, 'workerPr')
        .mockImplementation(() => new Promise((resolve) => setImmediate(resolve, pr)))
      const read = (deadlineMs = 4000) =>
        join.readLinkedWorkers(['shared'], { ownerDetail: true, deadlineMs })
      const abandoned = Array.from({ length: 10 }, () => read(10))
      await new Promise((resolve) => setImmediate(resolve))
      expect(join['detail']['queued'].size).toBe(1)
      await vi.advanceTimersByTimeAsync(10)
      expect((await Promise.all(abandoned)).every((result) => !result.size)).toBe(true)
      expect(join['detail']['queued'].size).toBe(0)
      expect(probes).not.toHaveBeenCalled()

      const expiring = read(10)
      const reads = Array.from({ length: count }, () => read())
      await vi.advanceTimersByTimeAsync(10)
      expect((await expiring).size).toBe(0)
      expect(join['detail']['queued'].size).toBe(1)
      await new Promise((resolve) => setImmediate(resolve))
      slots[0].resolve(null)
      const results = await Promise.all(reads)
      expect(probes).toHaveBeenCalledTimes(1)
      expect(results.every((result) => result.get('shared')?.pr === pr)).toBe(true)
      for (const slot of slots.slice(1)) {
        slot.resolve(null)
      }
      await Promise.all(held)
    }
  )

  // PR #84442: waking every lane for a single free slot made registrations quadratic.
  it.each([
    [10, 72],
    [100, 792]
  ])('queues each blocked checkout once across %i concurrent owner reads', async (count, limit) => {
    const join = localJoin()
    const queued = join['detail']['queued']
    const registrations = vi.spyOn(queued, 'set')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: settle each checkout on a separate turn.
    const target = join as unknown as { workerPr: () => Promise<null> }
    vi.spyOn(target, 'workerPr').mockImplementation(
      () => new Promise((resolve) => setImmediate(resolve, null))
    )
    const reads = await Promise.all(
      Array.from({ length: count }, (_, item) => {
        const refs = Array.from({ length: 8 }, (_, i) => `${item}-${i}`)
        return join.readLinkedWorkers(refs, { ownerDetail: true })
      })
    )
    expect(reads.every((read) => read.size === 8)).toBe(true)
    expect(queued.size).toBe(0)
    expect(registrations.mock.calls.length).toBeLessThanOrEqual(limit)
  })

  it('passes freed slots through expired, throwing and duplicate checkout waiters', async () => {
    const detail = newJoin()['detail']
    const budget = { cancel: new Set<() => void>(), isExpired: () => false }
    const slots = Array.from({ length: 8 }, () => Promise.withResolvers<null>())
    const running = slots.map((slot, i) => detail.probe(String(i), () => slot.promise, budget))
    let expired = false
    const unexpected = (): never => {
      throw new Error('unexpected start')
    }
    const head = detail.probe('expired', unexpected, { ...budget, isExpired: () => expired })
    const failed = detail.probe(
      'throws',
      () => {
        throw new Error('start failed')
      },
      budget
    )
    const shared = Promise.withResolvers<null>()
    const first = detail.probe('shared', () => shared.promise, budget)
    const duplicate = detail.probe('shared', unexpected, budget)
    const tail = detail.probe('tail', async () => null, budget)

    expired = true
    slots[0].reject(new Error('probe failed'))
    await expect(running[0]).rejects.toThrow('probe failed')
    await expect(head).resolves.toBeUndefined()
    await expect(failed).rejects.toThrow('start failed')
    await new Promise((resolve) => setImmediate(resolve))
    expect(detail['queued'].size).toBe(1)
    slots[1].resolve(null)
    await expect(tail).resolves.toBeNull()
    shared.resolve(null)
    for (const slot of slots.slice(2)) {
      slot.resolve(null)
    }
    await Promise.all([first, duplicate, ...running.slice(1)])
    expect(budget.cancel.size).toBe(0)
  })

  it('shares a stalled checkout across refreshes while other items keep returning workers', async () => {
    const join = localJoin()
    const held = Promise.withResolvers<null>()
    let stalled = 0
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: defer only the stalled checkout.
    const target = join as unknown as { workerPr: (worker: BotWorkWorker) => Promise<null> }
    vi.spyOn(target, 'workerPr').mockImplementation((worker) => {
      if (worker.dispatchId === 'healthy') {
        return Promise.resolve(null)
      }
      stalled++
      return held.promise
    })
    const expired = vi.fn()
    const options = { ownerDetail: true, deadlineMs: 200 }
    for (let i = 0; i < 10; i++) {
      const bad = join.readLinkedWorkers(['stalled'], options)
      await vi.advanceTimersByTimeAsync(200)
      expect((await bad).size).toBe(0)
      const good = join.readLinkedWorkers(['healthy'], { ...options, onDeadlineExpired: expired })
      await vi.advanceTimersByTimeAsync(200)
      expect.soft((await good).get('healthy')?.worker?.dispatchId).toBe('healthy')
    }
    held.resolve(null)
    expect(expired).not.toHaveBeenCalled()
    expect(stalled).toBe(1)
  })

  it('keeps finished workers when the PR phase exceeds the deadline', async () => {
    const refs = Array.from({ length: 8 }, () => failedWorker('exit'))
    db.db.prepare("UPDATE worker_dispatches SET worktree_id = 'repo::/' || dispatch_id").run()
    const join = newJoin()
    const reader = orchestrationReader()
    const calls = vi.spyOn(reader, 'read')
    const started = Promise.withResolvers<void>()
    const held = Promise.withResolvers<null>()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: hold the PR phase after the real state read.
    const target = join as unknown as { workerPr: () => Promise<null> }
    vi.spyOn(target, 'workerPr').mockImplementation(() => {
      started.resolve()
      return held.promise
    })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    const expired = vi.fn()
    const options = { ownerDetail: true, deadlineMs: 200, onDeadlineExpired: expired }
    const first = join.readLinkedWorkers(refs, options)
    await started.promise
    await vi.advanceTimersByTimeAsync(200)
    expect((await first).size).toBe(0)
    expect(expired).toHaveBeenCalledOnce()
    for (let turn = 0; turn < 3; turn++) {
      await new Promise((resolve) => setImmediate(resolve))
    }
    held.resolve(null)
    const second = await join.readLinkedWorkers(refs, options)
    expect(refs.map((ref) => second.get(ref)?.worker?.dispatchId)).toEqual(refs)
    expect(calls.mock.calls.filter(([, name]) => name === 'workerLineageRows')).toHaveLength(1)
  })

  it('caps ownerDetail PR probes to 8 concurrent lanes at N=100 and N=1,000 and stops admitting after expiry', async () => {
    const join = newJoin()
    for (const count of [100, 1_000]) {
      const refs = Array.from({ length: count }, (_, i) => `ctx_${i}`)
      vi.spyOn(LinkedWorkerStates.prototype, 'readStates').mockResolvedValueOnce({
        states: new Map(refs.map((ref) => [ref, { worker: localWorker(ref), report: null }])),
        keep: () => {},
        publish: () => false,
        stale: async () => false
      })
      let active = 0
      let peak = 0
      let started = 0
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: spying on private workerPr for concurrency contract.
      vi.spyOn(join as unknown as { workerPr: () => Promise<null> }, 'workerPr').mockImplementation(
        async () => {
          started += 1
          active += 1
          peak = Math.max(peak, active)
          await Promise.resolve()
          active -= 1
          return null
        }
      )
      let expired = false
      const reads = await join.readLinkedWorkers(refs, {
        ownerDetail: true,
        onDeadlineExpired: () => {
          expired = true
        }
      })
      expect(expired).toBe(false)
      expect(started).toBe(count)
      expect(peak).toBe(8)
      expect(reads.size).toBe(count)
    }
  })

  it.each([100, 1_000])(
    'bounds stalled probes across 20 expired reads of %i refs',
    async (count) => {
      const join = newJoin()
      const refs = Array.from({ length: count }, (_, i) => `ctx_${i}`)
      let tailReads = 0
      vi.spyOn(LinkedWorkerStates.prototype, 'readStates').mockImplementation(async (ids) => {
        const states = new Map(ids.map((ref) => [ref, { worker: localWorker(ref), report: null }]))
        // The old pool claimed every remaining index even when the callback skipped the probe.
        if (ids.length > 8) {
          Object.defineProperty(ids, 8, {
            get: () => {
              tailReads++
              return refs[8]
            }
          })
        }
        return {
          states,
          keep: () => {},
          publish: () => false,
          stale: async () => false
        }
      })
      const held = Promise.withResolvers<null>()
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: hold only the workspace lookup pending.
      const target = join as unknown as { workerPr: () => Promise<null> }
      const probes = vi.spyOn(target, 'workerPr').mockImplementation(() => held.promise)
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
      const expired = vi.fn()
      const fallbacks = []
      for (let i = 0; i < 20; i++) {
        const pending = join.readLinkedWorkers(refs, {
          ownerDetail: true,
          deadlineMs: 20,
          onDeadlineExpired: expired
        })
        await vi.advanceTimersByTimeAsync(20)
        fallbacks.push(await pending)
      }
      expect(expired).toHaveBeenCalledTimes(20)
      expect.soft(probes).toHaveBeenCalledTimes(8)
      const recovering = join.readLinkedWorkers(['independent'], { ownerDetail: true })
      held.resolve(null)
      await new Promise((resolve) => setImmediate(resolve))
      expect(tailReads).toBe(0)
      expect((await recovering).get('independent')?.worker?.dispatchId).toBe('independent')
      expect(probes).toHaveBeenCalledTimes(9)
      expect(fallbacks.every((map) => map.size === 0)).toBe(true)
      expect((await join.readLinkedWorkers(refs, { ownerDetail: true })).size).toBe(count)
    }
  )

  it('propagates unexpected rejections without masking them as deadlines and leaves non-ownerDetail callers uncapped', async () => {
    const join = newJoin()
    const boom = new Error('unexpected stale failure')
    vi.spyOn(LinkedWorkerStates.prototype, 'readStates').mockResolvedValueOnce({
      states: new Map(),
      keep: () => {},
      publish: () => false,
      stale: async () => {
        throw boom
      }
    })
    let expired = false
    await expect(
      join.readLinkedWorkers(['ctx_1'], {
        ownerDetail: true,
        deadlineMs: 500,
        onDeadlineExpired: () => {
          expired = true
        }
      })
    ).rejects.toThrow(boom)
    expect(expired).toBe(false)

    // Non-ownerDetail callers keep full parallelism and ignore deadlineMs.
    const refs = Array.from({ length: 12 }, (_, i) => `ctx_list_${i}`)
    vi.spyOn(LinkedWorkerStates.prototype, 'readStates').mockResolvedValueOnce({
      states: new Map(refs.map((ref) => [ref, { worker: localWorker(ref), report: null }])),
      keep: () => {},
      publish: () => false,
      stale: async () => false
    })
    let active = 0
    let peak = 0
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: verifying non-ownerDetail parallelism is unchanged.
    vi.spyOn(join as unknown as { workerPr: () => Promise<null> }, 'workerPr').mockImplementation(
      async () => {
        active += 1
        peak = Math.max(peak, active)
        await Promise.resolve()
        active -= 1
        return null
      }
    )
    const reads = await join.readLinkedWorkers(refs)
    expect(peak).toBe(12)
    expect(reads.size).toBe(12)
  })

  it('projects compact report subjects at SQLite source, omitting megabyte bodies while keeping full reads intact', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-compact-reports-'))
    const filePath = join(dir, 'orchestration.sqlite')
    const fileDb = new OrchestrationDb(filePath)
    try {
      const largeBody = 'B'.repeat(1_048_576)
      const makeWorker = (taskResult: string | null, dispatchFailure?: string): string => {
        const id = failedWorker(dispatchFailure ?? 'exit', undefined, fileDb)
        if (taskResult !== null) {
          const task = fileDb.dispatches.getDispatchContextById(id)!.task_id
          fileDb.db.prepare('UPDATE tasks SET result = ? WHERE id = ?').run(taskResult, task)
        }
        return id
      }
      const structured = (subject: unknown) => JSON.stringify({ subject, body: largeBody })
      const cases = [
        structured('Shipped PR'),
        '{"subject":"a","subject":"b"}',
        '{"sub\\u006aect":"escaped"}',
        '{"subject":"\\ud800"}',
        '  Plain text report  ',
        '  \n\t ',
        null,
        '{"subject": "broken',
        '{"body":"only-body"}',
        ...[null, true, false, 0, 3.14, [1, 'a'], { k: 1 }].map(structured)
      ].map((raw) => ({ id: makeWorker(raw), raw }))
      const override = structured('Explicit task result')
      const stale = encodeTurnFailureResult({ subject: 'Stale task failure', body: largeBody })
      const failure = encodeTurnFailureResult({ subject: 'Dispatch turn failure', body: largeBody })
      cases.push(
        { id: makeWorker(override, failure), raw: override },
        { id: makeWorker(stale, failure), raw: failure }
      )
      const deep = makeWorker(
        `{"subject":"ok","body":"${'x'.repeat(10000)}","extra":${'['.repeat(1001)}0${']'.repeat(1001)}}`
      )
      const ids = cases.map((c) => c.id)
      const direct = batchDispatchReports(fileDb, [ids[0]!, deep], false)
      expect(direct.get(ids[0]!)?.subject).toBe('Shipped PR')
      expect(direct.get(deep)).toEqual({ subject: 'ok', body: null })
      for (const [raw, subject] of [
        ['{"subject":1234567890123456789}', '1234567890123456800'],
        ['{"subject":"a","subject":"b"}', 'b'],
        ['{"subject":"\\ud800"}', '\ud800']
      ] as const) {
        const id = failedWorker('exit')
        db.taskStatus.updateTaskStatus(
          db.dispatches.getDispatchContextById(id)!.task_id,
          'failed',
          raw
        )
        let cached = newJoin()
        const compact = async () =>
          (await cached.readLinkedWorkers([id], { ownerList: true })).get(id)?.report?.subject
        expect(await compact()).toBe(subject)
        expect((await itemLinkKept(id, cached)).report?.subject).toBe(subject)
        expect(await compact()).toBe(subject)
        cached = newJoin()
        expect((await itemLinkKept(id, cached)).report?.subject).toBe(subject)
        expect(await compact()).toBe(subject)
      }
      const size = (rows: ReadonlyMap<string, unknown>) => JSON.stringify([...rows.values()]).length
      expect(size(batchReadDispatchResults(fileDb, ids, true))).toBeLessThan(4096)
      expect(size(batchReadDispatchResults(fileDb, ids))).toBeGreaterThan(5 * 1_048_576)
      function readReports(reportDispatchIds: string[], includeReportBody: boolean) {
        const result = handleOrchestrationRead({
          id: 1,
          path: filePath,
          read: 'linkedWorkerReportsAndReasons',
          args: { reportDispatchIds, reasonDispatchIds: [], includeReportBody }
        })
        if (!result.ok) {
          throw new Error(result.error)
        }
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this operation returns reports and reasons.
        return (result.value as { reports: ReturnType<typeof batchDispatchReports> }).reports
      }
      const workerCompactReports = readReports(ids, false)
      expect(size(workerCompactReports)).toBeLessThan(4096)
      expect(readReports([ids[0]!], true).get(ids[0]!)).toEqual({
        subject: 'Shipped PR',
        body: largeBody
      })
      for (const entry of cases) {
        const expectedFull = taskReport(entry.raw)
        const expectedCompact = expectedFull ? { subject: expectedFull.subject, body: null } : null
        expect(workerCompactReports.get(entry.id), entry.id).toEqual(expectedCompact)
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: simulate an unreadable connection.
      expect(batchDispatchReports({} as never, ids, false).size).toBe(0)
      const absent = failedWorker('exit')
      const join = newJoin()
      expect(
        (await join.readLinkedWorkers([absent], { ownerList: true })).get(absent)?.report
      ).toBeNull()
      expect((await itemLink(absent, join)).report).toBeNull()
    } finally {
      closeReaderEntry()
      fileDb.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
