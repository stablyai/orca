import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  batchReadCompactDispatchResults,
  batchReadDispatchResults
} from '../../runtime/orchestration/db/dispatch-context/batch-worker-lineage'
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
import { BotItemLinkJoin } from './bot-items-link-join'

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
    startOptions: { agent?: string } = { agent: 'codex' }
  ): string {
    const task = db.tasks.createTask({ runId: 'run_legacy_local', spec: 'Polish the strip' })
    const { dispatch } = db.workerStarts.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: 10,
      taskId: task.id,
      startOptions
    })
    db.dispatchCompletion.failDispatch(dispatch.id, error, { workerProcessExited: true })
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
        return { states: new Map(), keep: () => {}, stale: async () => true }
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
        const task = fileDb.tasks.createTask({ runId: 'run_legacy_local', spec: 'Work' })
        const { dispatch } = fileDb.workerStarts.createStartingWorkerDispatch({
          creator: { kind: 'system' },
          maxDepth: 10,
          taskId: task.id,
          startOptions: { agent: 'codex' }
        })
        fileDb.dispatchCompletion.failDispatch(dispatch.id, dispatchFailure ?? 'exit', {
          workerProcessExited: true
        })
        if (taskResult !== null) {
          fileDb.db.prepare('UPDATE tasks SET result = ? WHERE id = ?').run(taskResult, task.id)
        }
        return dispatch.id
      }

      const cases: readonly { name: string; id: string; raw: string | null }[] = [
        {
          name: 'large-structured',
          id: makeWorker(JSON.stringify({ subject: 'Shipped PR', body: largeBody })),
          raw: JSON.stringify({ subject: 'Shipped PR', body: largeBody })
        },
        {
          name: 'task-override-over-turn-failure',
          id: makeWorker(
            JSON.stringify({ subject: 'Explicit task result', body: largeBody }),
            encodeTurnFailureResult({ subject: 'Ignored failure', body: largeBody })
          ),
          raw: JSON.stringify({ subject: 'Explicit task result', body: largeBody })
        },
        {
          name: 'turn-failure-fallback',
          id: makeWorker(
            encodeTurnFailureResult({ subject: 'Stale task failure', body: largeBody }),
            encodeTurnFailureResult({ subject: 'Dispatch turn failure', body: largeBody })
          ),
          raw: encodeTurnFailureResult({ subject: 'Dispatch turn failure', body: largeBody })
        },
        {
          name: 'plain-text',
          id: makeWorker('  Plain text report  '),
          raw: '  Plain text report  '
        },
        { name: 'whitespace-only', id: makeWorker('  \n\t '), raw: '  \n\t ' },
        { name: 'absent', id: makeWorker(null), raw: null },
        {
          name: 'malformed-json',
          id: makeWorker('{"subject": "broken'),
          raw: '{"subject": "broken'
        },
        {
          name: 'missing-subject-key',
          id: makeWorker(JSON.stringify({ body: 'only-body' })),
          raw: JSON.stringify({ body: 'only-body' })
        },
        {
          name: 'null-subject',
          id: makeWorker(JSON.stringify({ subject: null, body: largeBody })),
          raw: JSON.stringify({ subject: null, body: largeBody })
        },
        {
          name: 'bool-true-subject',
          id: makeWorker(JSON.stringify({ subject: true, body: largeBody })),
          raw: JSON.stringify({ subject: true, body: largeBody })
        },
        {
          name: 'bool-false-subject',
          id: makeWorker(JSON.stringify({ subject: false, body: largeBody })),
          raw: JSON.stringify({ subject: false, body: largeBody })
        },
        {
          name: 'number-zero-subject',
          id: makeWorker(JSON.stringify({ subject: 0, body: largeBody })),
          raw: JSON.stringify({ subject: 0, body: largeBody })
        },
        {
          name: 'number-real-subject',
          id: makeWorker(JSON.stringify({ subject: 3.14, body: largeBody })),
          raw: JSON.stringify({ subject: 3.14, body: largeBody })
        },
        {
          name: 'array-subject',
          id: makeWorker(JSON.stringify({ subject: [1, 'a'], body: largeBody })),
          raw: JSON.stringify({ subject: [1, 'a'], body: largeBody })
        },
        {
          name: 'object-subject',
          id: makeWorker(JSON.stringify({ subject: { k: 1 }, body: largeBody })),
          raw: JSON.stringify({ subject: { k: 1 }, body: largeBody })
        }
      ]

      const ids = cases.map((c) => c.id)
      const compactSqlRows = batchReadCompactDispatchResults(fileDb, ids)
      const fullSqlRows = batchReadDispatchResults(fileDb, ids)
      const compactSqlBytes = JSON.stringify([...compactSqlRows.values()]).length
      const fullSqlBytes = JSON.stringify([...fullSqlRows.values()]).length
      expect(compactSqlBytes).toBeLessThan(4_096)
      expect(fullSqlBytes).toBeGreaterThan(5 * 1_048_576)

      const workerCompact = handleOrchestrationRead({
        id: 1,
        path: filePath,
        read: 'linkedWorkerReportsAndReasons',
        args: { reportDispatchIds: ids, reasonDispatchIds: [], includeReportBody: false }
      })
      expect(workerCompact.ok).toBe(true)
      if (!workerCompact.ok) {
        throw new Error(workerCompact.error)
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: linkedWorkerReportsAndReasons returns `{ reports, reasons }`.
      const workerCompactValue = workerCompact.value as {
        reports: Map<string, { subject: string; body: string | null } | null>
      }
      const workerCompactReports = workerCompactValue.reports
      expect(JSON.stringify([...workerCompactReports.values()]).length).toBeLessThan(4_096)

      const workerFull = handleOrchestrationRead({
        id: 2,
        path: filePath,
        read: 'linkedWorkerReportsAndReasons',
        args: { reportDispatchIds: [cases[0]!.id], reasonDispatchIds: [], includeReportBody: true }
      })
      expect(workerFull.ok).toBe(true)
      if (!workerFull.ok) {
        throw new Error(workerFull.error)
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: linkedWorkerReportsAndReasons returns `{ reports, reasons }`.
      const workerFullValue = workerFull.value as {
        reports: Map<string, { subject: string; body: string | null } | null>
      }
      const workerFullReports = workerFullValue.reports
      expect(workerFullReports.get(cases[0]!.id)).toEqual({
        subject: 'Shipped PR',
        body: largeBody
      })

      for (const entry of cases) {
        const expectedFull = taskReport(entry.raw)
        const expectedCompact = expectedFull ? { subject: expectedFull.subject, body: null } : null
        expect(workerCompactReports.get(entry.id), entry.name).toEqual(expectedCompact)
      }

      // Unreadable DB returns empty map (distinct from absent null entries).
      const unreadable = batchDispatchReports(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: simulating unreadable SQLite handle.
        {
          db: {
            prepare: () => {
              throw new Error('db locked')
            }
          }
        } as never,
        [cases[0]!.id],
        false
      )
      expect(unreadable.has(cases[0]!.id)).toBe(false)

      // Cold & warm compact -> full -> compact cache transitions on BotItemLinkJoin:
      // compact caches bodyOmitted=true (even with projected body: null), full still fetches body,
      // and warm compact never downgrades a complete cached report.
      const largeId = failedWorker('exit')
      const absentId = failedWorker('exit')
      const smallId = failedWorker('exit')
      db.taskStatus.updateTaskStatus(
        db.dispatches.getDispatchContextById(largeId)!.task_id,
        'failed',
        JSON.stringify({ subject: 'Big', body: largeBody })
      )
      db.taskStatus.updateTaskStatus(
        db.dispatches.getDispatchContextById(smallId)!.task_id,
        'failed',
        JSON.stringify({ subject: 'Small', body: 'full-body' })
      )
      const join = newJoin()
      const readerSpy = vi.spyOn(orchestrationReader(), 'read')
      const reportCalls = () =>
        readerSpy.mock.calls.filter(([, name]) => name === 'linkedWorkerReportsAndReasons')

      // Cold compact (ownerList: true)
      const coldCompact = await join.readLinkedWorkers([largeId, absentId, smallId], {
        ownerList: true,
        includeReportBody: false
      })
      expect(coldCompact.get(largeId)?.report).toEqual({ subject: 'Big', body: null })
      expect(coldCompact.get(absentId)?.report).toBeNull()
      expect(coldCompact.get(smallId)?.report).toEqual({ subject: 'Small', body: null })
      expect(reportCalls()).toHaveLength(1)
      expect(reportCalls()[0]?.[2]).toMatchObject({ includeReportBody: false })
      for (let i = 0; i < 2; i++) {
        await new Promise((resolve) => setImmediate(resolve))
      }

      // Warm compact -> 0 report reads
      readerSpy.mockClear()
      const warmCompact = await join.readLinkedWorkers([largeId, absentId, smallId], {
        ownerList: true,
        includeReportBody: false
      })
      expect(warmCompact.get(largeId)?.report).toEqual({ subject: 'Big', body: null })
      expect(warmCompact.get(smallId)?.report).toEqual({ subject: 'Small', body: null })
      expect(reportCalls()).toHaveLength(0)

      // Full after compact -> fetches omitted bodies for largeId and smallId, skips absentId
      readerSpy.mockClear()
      const fullAfterCompact = await join.readLinkedWorkers([largeId, absentId, smallId])
      expect(fullAfterCompact.get(largeId)?.report).toEqual({ subject: 'Big', body: largeBody })
      expect(fullAfterCompact.get(absentId)?.report).toBeNull()
      expect(fullAfterCompact.get(smallId)?.report).toEqual({ subject: 'Small', body: 'full-body' })
      expect(reportCalls()).toHaveLength(1)
      expect(reportCalls()[0]?.[2]).toMatchObject({
        includeReportBody: true,
        reportDispatchIds: [largeId, smallId]
      })

      // Compact after full -> 0 reads, and never downgrades complete cached smallId
      readerSpy.mockClear()
      const compactAfterFull = await join.readLinkedWorkers([smallId], {
        ownerList: true,
        includeReportBody: false
      })
      expect(compactAfterFull.get(smallId)?.report).toEqual({ subject: 'Small', body: null })
      expect(reportCalls()).toHaveLength(0)

      // Full again for smallId -> 0 reads (complete cached report preserved)
      const fullSmallAgain = await join.readLinkedWorkers([smallId])
      expect(fullSmallAgain.get(smallId)?.report).toEqual({ subject: 'Small', body: 'full-body' })
      expect(reportCalls()).toHaveLength(0)
    } finally {
      closeReaderEntry()
      fileDb.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
