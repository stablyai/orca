import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { recordMessageSenderDispatch } from '../../runtime/orchestration/db/messages/message-sender-dispatch'
import { recordRemoteDispatchState } from '../../runtime/orchestration/db/remote-owned/remote-dispatch-records'
import {
  adoptRemoteAttempt,
  recordRemoteStart,
  reserveRemotePlacement
} from '../../runtime/orchestration/db/remote-owned/remote-placements'
import { openRemoteRunLink } from '../../runtime/orchestration/db/remote-owned/remote-run-links'
import { orchestrationReader } from '../../runtime/orchestration/db/reader-worker/orchestration-reader-client'
import type { BotItemLinkView } from '../../../shared/bots/items/bot-items'
import type { BotWorkRuntime } from '../work/bot-work-runtime'
import type { BotWorkWorker } from '../work/bot-work-types'
import { ownerStatusShouldWake, readOwnerCloseInactiveWorkLinks } from './bot-item-passive-wake'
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
    const dbs = { getOrchestrationDb: () => db, getOrchestrationFleetAgentStatusSnapshot: () => [] }
    const host = { getAgentStatusSnapshotFn: null }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a worker with no terminal reads the DB and an empty status snapshot only.
    const runtime = { parts: { orchestration: dbs, host } } as unknown as BotWorkRuntime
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

  it('shows a remote-owned worker’s live state, worker_done report, and follow-up latest', async () => {
    const server = {
      environmentId: 'env_studio',
      name: 'Mac Studio',
      peerFingerprint: 'fp_studio',
      homePeerFingerprint: 'fp_home',
      pairingRevision: 1
    }
    const runId = db.runs.createRun({
      objective: 'Remote item work',
      coordinatorHandle: null,
      coordinatorPaneKey: null
    }).id
    const link = openRemoteRunLink(db, runId, server)
    const taskId = 'task_remote_item_1'
    reserveRemotePlacement(db, {
      link,
      taskId,
      requestKey: 'k1',
      create: { spec: 'Run build on Studio' },
      creator: { kind: 'system' },
      originRef: 'bot-item:item_1'
    })
    recordRemoteStart(db, {
      conversationId: link.conversation_id,
      taskId,
      dispatchId: 'ctx_remote_1',
      requestKey: 'k1',
      agent: 'codex'
    })
    const join = newJoin()
    const working = await itemLink('ctx_remote_1', join)
    expect(working).toMatchObject({
      ref: 'ctx_remote_1',
      latest: null,
      state: 'working',
      host: 'Mac Studio',
      agent: 'codex',
      report: null
    })

    recordRemoteDispatchState(db, 'ctx_remote_1', {
      status: 'completed',
      worker_state: 'succeeded',
      last_failure: null,
      agent: 'codex'
    })
    db.workerReports.settleRemoteAttemptResult({
      taskId,
      dispatchId: 'ctx_remote_1',
      outcome: 'succeeded',
      result: JSON.stringify({ subject: 'Build green', body: 'All tests passed on Mac Studio.' }),
      correctedUnobservedPrompt: false
    })
    const done = await itemLink('ctx_remote_1', join)
    expect(done).toMatchObject({
      ref: 'ctx_remote_1',
      latest: null,
      state: 'completed',
      host: 'Mac Studio',
      report: { subject: 'Build green', body: 'All tests passed on Mac Studio.' }
    })

    // A follow-up on the remote server whose Task exists only on the server still shows as latest with its worker_done report.
    adoptRemoteAttempt(db, link, {
      taskId: 'task_server_only_followup',
      dispatchId: 'ctx_remote_followup',
      agent: 'codex',
      earlierDispatchId: 'ctx_remote_1',
      followUpOfDispatchId: 'ctx_remote_1'
    })
    recordRemoteDispatchState(db, 'ctx_remote_followup', {
      status: 'completed',
      worker_state: 'succeeded',
      last_failure: null,
      agent: 'codex'
    })
    const msg = db.messages.insertMessage({
      from: 'term_remote_worker',
      to: `run:${runId}`,
      subject: 'Follow-up done',
      body: 'Applied review feedback.',
      type: 'worker_done',
      payload: JSON.stringify({
        taskId: 'task_server_only_followup',
        dispatchId: 'ctx_remote_followup',
        outcome: 'succeeded'
      }),
      runId
    })
    recordMessageSenderDispatch(db, msg.id, 'ctx_remote_followup')
    const followed = await itemLink('ctx_remote_1', join)
    expect(followed).toMatchObject({
      ref: 'ctx_remote_1',
      latest: 'ctx_remote_followup',
      state: 'completed',
      host: 'Mac Studio',
      report: { subject: 'Follow-up done', body: 'Applied review feedback.' }
    })
  })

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

  function countKeepCallbacks() {
    let count = 0
    const orig = LinkedWorkerStates.prototype.readStates
    vi.spyOn(LinkedWorkerStates.prototype, 'readStates').mockImplementation(async function (
      this: LinkedWorkerStates,
      ...args
    ) {
      const snapshot = await orig.apply(this, args)
      const keep = snapshot.keep
      snapshot.keep = () => {
        count += 1
        keep()
      }
      return snapshot
    })
    return {
      count: () => count,
      reset: () => {
        count = 0
      }
    }
  }

  function holdLineageRead() {
    const reader = orchestrationReader()
    const read = reader.read.bind(reader)
    let held = Promise.withResolvers<void>()
    let started = Promise.withResolvers<void>()
    const signals: (AbortSignal | undefined)[] = []
    const calls = vi.spyOn(reader, 'read').mockImplementation(async (conn, name, args, signal) => {
      if (name === 'workerLineageRows') {
        signals.push(signal)
        started.resolve()
        await held.promise
      }
      return read(conn, name, args, signal)
    })
    return {
      calls,
      signals,
      started: () => started.promise,
      release: () => held.resolve(),
      reset: () => {
        calls.mockClear()
        signals.length = 0
        held = Promise.withResolvers<void>()
        started = Promise.withResolvers<void>()
      }
    }
  }

  async function flushImmediate() {
    for (let turn = 0; turn < 3; turn++) {
      await new Promise((resolve) => setImmediate(resolve))
    }
  }

  it('keeps a shared cold flight alive for a live subscriber and aborts it with no keep once the last caller cancels', async () => {
    const refs = Array.from({ length: 10 }, () => failedWorker('exit'))
    const join = newJoin()
    const keeps = countKeepCallbacks()
    const gate = holdLineageRead()
    const firstAbort = new AbortController()
    const first = join.readLinkedWorkers(refs, { ownerDetail: true, signal: firstAbort.signal })
    const second = join.readLinkedWorkers(refs, { ownerDetail: true })
    await gate.started()
    firstAbort.abort(new Error('first caller left'))
    await expect(first).rejects.toThrow('first caller left')
    expect(gate.signals[0]?.aborted).toBe(false)

    gate.release()
    expect((await second).size).toBe(10)
    expect(gate.calls.mock.calls.filter(([, name]) => name === 'workerLineageRows')).toHaveLength(1)
    await flushImmediate()
    expect(keeps.count()).toBe(1)
    expect(join['detail']['pending'].size).toBe(0)

    // Cancelling the sole caller aborts the flight, skips later hops, and skips scheduleKeep.
    const freshRefs = Array.from({ length: 5 }, () => failedWorker('exit'))
    keeps.reset()
    gate.reset()
    const expired = vi.fn()
    const abort = new AbortController()
    const cancelled = join.readLinkedWorkers(freshRefs, {
      ownerDetail: true,
      deadlineMs: 4_000,
      onDeadlineExpired: expired,
      signal: abort.signal
    })
    await gate.started()
    abort.abort(new Error('caller left'))
    await expect(cancelled).rejects.toThrow('caller left')
    expect(expired).not.toHaveBeenCalled()
    expect(gate.signals[0]?.aborted).toBe(true)
    expect(join['detail']['pending'].size).toBe(0)

    gate.release()
    await flushImmediate()
    expect(
      gate.calls.mock.calls.filter(
        ([, name]) => name === 'dispatchWorkerListing' || name === 'linkedWorkerReportsAndReasons'
      )
    ).toHaveLength(0)
    expect(keeps.count()).toBe(0)
    expect(join['states']['kept'].has(freshRefs[0]!)).toBe(false)

    // A live successor after cancellation starts a fresh flight and succeeds cleanly.
    gate.calls.mockRestore()
    expect((await join.readLinkedWorkers(freshRefs, { ownerDetail: true })).size).toBe(5)
  })

  it('keeps a deadline-expired flight warming the cache once even if a later caller cancels', async () => {
    const refs = Array.from({ length: 5 }, () => failedWorker('exit'))
    const join = newJoin()
    const keeps = countKeepCallbacks()
    const gate = holdLineageRead()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    const expired = vi.fn()
    const first = join.readLinkedWorkers(refs, {
      ownerDetail: true,
      deadlineMs: 200,
      onDeadlineExpired: expired
    })
    const concurrentAbort = new AbortController()
    const second = join.readLinkedWorkers(refs, {
      ownerDetail: true,
      deadlineMs: 600,
      signal: concurrentAbort.signal
    })
    await gate.started()
    await vi.advanceTimersByTimeAsync(200)
    expect((await first).size).toBe(0)
    expect(expired).toHaveBeenCalledOnce()
    expect(gate.signals[0]?.aborted).toBe(false)

    // Once any subscriber expired by deadline, cancelling a remaining or later caller must not abort warmup.
    concurrentAbort.abort(new Error('second caller left'))
    await expect(second).rejects.toThrow('second caller left')
    expect(gate.signals[0]?.aborted).toBe(false)
    expect(join['detail']['pending'].size).toBe(1)

    const lateAbort = new AbortController()
    const third = join.readLinkedWorkers(refs, {
      ownerDetail: true,
      deadlineMs: 600,
      signal: lateAbort.signal
    })
    lateAbort.abort(new Error('late caller left'))
    await expect(third).rejects.toThrow('late caller left')
    expect(gate.signals[0]?.aborted).toBe(false)
    expect(join['detail']['pending'].size).toBe(1)

    gate.release()
    await flushImmediate()
    expect(keeps.count()).toBe(1)
    expect(join['detail']['pending'].size).toBe(0)
    expect(join['states']['kept'].has(refs[0]!)).toBe(true)
    expect((await join.readLinkedWorkers(refs, { ownerDetail: true })).size).toBe(5)
    expect(gate.calls.mock.calls.filter(([, name]) => name === 'workerLineageRows')).toHaveLength(1)
  })

  it('schedules keep once when a shared flight has both a deadline-expired and a live subscriber', async () => {
    const join = newJoin()
    const keeps = countKeepCallbacks()
    const gate = holdLineageRead()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })

    // 1. Mixed deadline-expired + live subscriber shares one read and runs keep once.
    const mixedRefs = Array.from({ length: 5 }, () => failedWorker('exit'))
    const expiring = join.readLinkedWorkers(mixedRefs, { ownerDetail: true, deadlineMs: 200 })
    const live = join.readLinkedWorkers(mixedRefs, { ownerDetail: true, deadlineMs: 4_000 })
    await gate.started()
    await vi.advanceTimersByTimeAsync(200)
    expect((await expiring).size).toBe(0)
    gate.release()
    expect((await live).size).toBe(5)
    await flushImmediate()
    expect(keeps.count()).toBe(1)
    expect(join['detail']['pending'].size).toBe(0)
    expect(join['states']['kept'].has(mixedRefs[0]!)).toBe(true)
    expect(gate.calls.mock.calls.filter(([, name]) => name === 'workerLineageRows')).toHaveLength(1)

    // 2. Deadline expiry still warms once even if the remaining live caller aborts in the PR phase.
    keeps.reset()
    gate.reset()
    const prRefs = Array.from({ length: 3 }, () => failedWorker('exit'))
    db.db
      .prepare(
        "UPDATE worker_dispatches SET worktree_id = 'repo::/' || dispatch_id WHERE dispatch_id IN (?, ?, ?)"
      )
      .run(...prRefs)
    const prStarted = Promise.withResolvers<void>()
    const prHeld = Promise.withResolvers<null>()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: hold PR lookup to abort after snapshot resolves.
    vi.spyOn(join as unknown as { workerPr: () => Promise<null> }, 'workerPr').mockImplementation(
      () => {
        prStarted.resolve()
        return prHeld.promise
      }
    )
    const expiring2 = join.readLinkedWorkers(prRefs, { ownerDetail: true, deadlineMs: 200 })
    const prAbort = new AbortController()
    const aborting = join.readLinkedWorkers(prRefs, {
      ownerDetail: true,
      deadlineMs: 4_000,
      signal: prAbort.signal
    })
    await gate.started()
    await vi.advanceTimersByTimeAsync(200)
    expect((await expiring2).size).toBe(0)
    gate.release()
    await prStarted.promise
    prAbort.abort(new Error('live caller left during pr'))
    await expect(aborting).rejects.toThrow('live caller left during pr')
    prHeld.resolve(null)
    await flushImmediate()
    expect(keeps.count()).toBe(1)
    expect(join['states']['kept'].has(prRefs[0]!)).toBe(true)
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
})
