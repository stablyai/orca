// A worker whose pane later bound its own Run checks that Run's mailbox, which also drains mail left in
// its pre-bind Dispatch. That residual drain must hold the same process fence as the worker branch: a
// replacement process in the pane, or a stale handle recovery refused, never reads the old Dispatch mail.
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import type { RpcContext } from '../../../core'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'
import { createRootDispatch } from '../../../../orchestration/db/root-dispatch-test-fixture'
import { readCoordinatorMailSnapshot } from '../../../../orchestration/db/messages/dispatch-read-mail'
import {
  observeWorker,
  reconsiderWorkerRest
} from '../../../../orchestration/workers/turn-stops/worker-presence-report'

const WORKER_HANDLE = 'term_worker-lead'
const REISSUED_HANDLE = 'term_worker-lead-reissued'
const WORKER_PANE = 'tab_lead:44444444-4444-4444-8444-444444444444'
const INCARNATION = 'wt::/repo/lead@@pty1:inc-original'
const REPLACEMENT = 'wt::/repo/lead@@pty1:inc-replacement'
const SUCCESSOR_HANDLE = 'term_worker-successor'
const SUCCESSOR_INCARNATION = 'wt::/repo/lead@@pty1:inc-successor'
const HOST_SCOPE = JSON.stringify({ kind: 'local', hostId: 'local' })

describe('Run check draining a pre-bind Dispatch after its worker process changed', () => {
  const harness = createOrchestrationRpcHarness()
  let db: OrchestrationDb
  let runtime: OrcaRuntimeService
  let ctx: RpcContext
  // The live handle in the worker pane and the process it runs; tests swap them to model a restart.
  let liveHandle = WORKER_HANDLE
  let paneIncarnation = INCARNATION

  afterEach(() => {
    harness.cleanup()
    liveHandle = WORKER_HANDLE
    paneIncarnation = INCARNATION
  })

  /** A worker Dispatch with unread mail, whose pane then bound a Run of its own. */
  function setup(): { dispatchId: string; leadRunId: string } {
    const { dispatchId } = setupDispatch()
    return { dispatchId, leadRunId: bindLeadRun() }
  }

  function bindLeadRun(): string {
    return db.runs.createRun({
      objective: 'lead Run',
      coordinatorHandle: WORKER_HANDLE,
      coordinatorPaneKey: WORKER_PANE
    }).id
  }

  function setupDispatch(): { dispatchId: string } {
    ;({ db, runtime, ctx } = harness.setup())
    vi.mocked(runtime.parts.records.getTerminalPaneKey).mockImplementation((handle) =>
      handle === 'term_coord'
        ? harness.coordinatorPaneKey
        : handle === liveHandle
          ? WORKER_PANE
          : null
    )
    vi.mocked(runtime.parts.records.getTerminalProcessIncarnation).mockImplementation((handle) =>
      handle === liveHandle ? paneIncarnation : null
    )
    vi.spyOn(runtime.parts.records, 'resolveTerminalHandleByProcessIncarnation').mockImplementation(
      (incarnation, hostScope) =>
        incarnation === paneIncarnation && hostScope === HOST_SCOPE ? liveHandle : null
    )
    vi.spyOn(runtime.parts.mail, 'notifyMessageArrived').mockImplementation(() => {})
    vi.spyOn(runtime, 'waitForMessage').mockResolvedValue('timed_out')
    const task = db.tasks.createTask({ spec: 'lead that later coordinates its own Run' })
    const dispatch = createRootDispatch(
      db,
      task.id,
      WORKER_HANDLE,
      WORKER_PANE,
      undefined,
      INCARNATION
    )
    db.db
      .prepare('UPDATE dispatch_contexts SET host_scope = ? WHERE id = ?')
      .run(HOST_SCOPE, dispatch.id)
    db.messages.insertMessage({
      from: 'term_coord',
      to: `dispatch:${dispatch.id}`,
      subject: 'pre-bind',
      body: 'Pre-bind instructions',
      runId: dispatch.run_id
    })
    return { dispatchId: dispatch.id }
  }

  const residualUnread = (dispatchId: string) =>
    db.inbox
      .getUnreadMessages(`dispatch:${dispatchId}`)
      .some((m) => m.body === 'Pre-bind instructions')

  const checkedBodies = (checked: unknown): string[] =>
    checked &&
    typeof checked === 'object' &&
    'messages' in checked &&
    Array.isArray(checked.messages)
      ? checked.messages.map((message: { body?: unknown }) => String(message.body))
      : []

  const check = (from: string, env: RpcContext, extra: Record<string, unknown> = {}) =>
    harness.call(
      'orchestration.check',
      { terminal: from, terminalPaneKey: WORKER_PANE, ...extra },
      env
    )

  const staleEnv = (): RpcContext => ({
    ...ctx,
    orchestrationCompatibilityEvidence: {
      terminalHandle: WORKER_HANDLE,
      paneKey: WORKER_PANE,
      launchToken: 'launch-token'
    }
  })

  it('reports a quiet finish after the lead takes redirected mail, but not after a successor takes it', async () => {
    const { dispatchId, leadRunId } = setup()
    const dispatch = db.dispatches.getDispatchContextById(dispatchId)!
    const send = (subject: string) =>
      harness.call(
        'orchestration.send',
        { from: 'term_coord', to: `dispatch:${dispatchId}`, subject },
        ctx
      )
    const finish = (fence: string) =>
      observeWorker(
        db,
        { kind: 'local', dispatch },
        {
          presence: 'at-rest',
          fence,
          legacyStopKey: fence,
          rest: { reason: 'finished', from: WORKER_HANDLE, lastOutput: undefined }
        },
        { getDb: () => db, notify: () => {}, isWaitingForMail: () => false }
      )

    await check(WORKER_HANDLE, ctx)
    expect(finish('initial')).toBe(true)
    await send('new instructions')
    expect(finish('unread')).toBe(false)
    await check(WORKER_HANDLE, ctx)
    expect(finish('consumed')).toBe(true)
    await send('more instructions')
    const successor = db.runBindings.bindRun({
      runId: leadRunId,
      coordinatorHandle: SUCCESSOR_HANDLE,
      coordinatorPaneKey: 'tab_next:55555555-5555-4555-8555-555555555555'
    })!
    const batch = db.runDeliveries.takeRunDelivery({
      runId: leadRunId,
      consumerGeneration: successor.consumer_generation,
      taker: { kind: 'terminal', handle: SUCCESSOR_HANDLE }
    })
    expect(batch?.messages.map((message) => message.subject)).toEqual(['more instructions'])
    expect(finish('after takeover')).toBe(false)
  })

  it('holds a quiet finish while the lead waits on its own Run, until that wait ends empty', async () => {
    const { dispatchId, leadRunId } = setup()
    const dispatch = db.dispatches.getDispatchContextById(dispatchId)!
    const { messageWaiters } = runtime.parts.input
    const reports = () =>
      db.inbox.getUnreadMessages(`run:${dispatch.run_id}`).filter((m) => m.type === 'escalation')
    const finish = (fence: string) =>
      observeWorker(
        db,
        { kind: 'local', dispatch },
        {
          presence: 'at-rest',
          fence,
          legacyStopKey: fence,
          rest: { reason: 'finished', from: WORKER_HANDLE, lastOutput: undefined }
        },
        runtime.parts.workers.workerTurnStopReportDeps
      )

    const finishWhileWaiting = async (subject: string, endWait: 'notify' | 'cancel') => {
      await harness.call(
        'orchestration.send',
        { from: 'term_coord', to: `dispatch:${dispatchId}`, subject },
        ctx
      )
      await check(WORKER_HANDLE, ctx, { run: leadRunId })
      const wait = messageWaiters.wait(`run:${leadRunId}`)
      expect(finish(subject)).toBe(false)
      messageWaiters[endWait](`run:${leadRunId}`)
      await wait
    }

    void runtime.parts.recovery.reportWorkerStopsAcrossRestartOnce()
    await finishWhileWaiting('first', 'notify')
    expect(reports()).toHaveLength(0)
    await finishWhileWaiting('second', 'cancel')
    expect(reports()).toHaveLength(1)
  })

  async function setupRunWait() {
    const { dispatchId, leadRunId } = setup()
    const dispatch = db.dispatches.getDispatchContextById(dispatchId)!
    const { messageWaiters } = runtime.parts.input
    const mailbox = `run:${leadRunId}`
    const deps = runtime.parts.workers.workerTurnStopReportDeps
    const reports = () =>
      db.inbox.getUnreadMessages(`run:${dispatch.run_id}`).filter((m) => m.type === 'escalation')
    void runtime.parts.recovery.reportWorkerStopsAcrossRestartOnce()
    await check(WORKER_HANDLE, ctx)
    const start = (peek: boolean, types?: string, run = leadRunId) => {
      const ready = Promise.withResolvers<void>()
      vi.mocked(runtime.waitForMessage).mockImplementationOnce((...args) => {
        const pending = messageWaiters.wait(...args)
        ready.resolve()
        return pending
      })
      const result = check(WORKER_HANDLE, liveHandle === REISSUED_HANDLE ? staleEnv() : ctx, {
        run,
        wait: true,
        peek,
        types
      })
      return { ready: ready.promise, result }
    }
    const finish = (fence: string, mailTaken: number) =>
      observeWorker(
        db,
        { kind: 'local', dispatch },
        {
          presence: 'at-rest',
          fence,
          legacyStopKey: fence,
          rest: { reason: 'finished', from: liveHandle, lastOutput: undefined, mailTaken }
        },
        deps
      )
    return { dispatchId, leadRunId, messageWaiters, mailbox, deps, reports, start, finish }
  }

  it.each(['earlier only', 'newer ends first', 'earlier ends first'])(
    'holds a finish until the last wait across the worker’s Runs ends (%s)',
    async (order) => {
      const { messageWaiters, mailbox, reports, start, finish } = await setupRunWait()
      const earlier = start(false)
      await earlier.ready
      const newerId = bindLeadRun()
      const newer = order === 'earlier only' ? undefined : start(false, undefined, newerId)
      await newer?.ready
      expect(finish('held', 1)).toBe(false)
      const cancel = async (address: string, result: Promise<unknown>) => {
        messageWaiters.cancel(address)
        await expect(result).resolves.toMatchObject({ cancelled: true })
      }
      if (newer && order === 'earlier ends first') {
        await cancel(mailbox, earlier.result)
        expect(reports()).toHaveLength(0)
        await cancel(`run:${newerId}`, newer.result)
      } else {
        if (newer) {
          await cancel(`run:${newerId}`, newer.result)
          expect(reports()).toHaveLength(0)
        }
        await cancel(mailbox, earlier.result)
      }
      expect(reports()).toHaveLength(1)
    }
  )

  it.each(['taken', 'unread'])(
    'recovers a Run-held finish after interruption with mail %s',
    async (state) => {
      const { dispatchId, leadRunId, messageWaiters, mailbox, deps, reports, finish } =
        await setupRunWait()
      const waiting = messageWaiters.wait(mailbox)
      expect(finish('held', 1)).toBe(false)
      await harness.call(
        'orchestration.send',
        {
          from: 'term_coord',
          to: `dispatch:${dispatchId}`,
          subject: 'instruction'
        },
        ctx
      )
      if (state === 'taken') {
        const batch = db.runDeliveries.takeRunDelivery({
          runId: leadRunId,
          consumerGeneration: db.runs.getRun(leadRunId)!.consumer_generation,
          taker: { kind: 'terminal', handle: WORKER_HANDLE, processIncarnation: INCARNATION }
        })
        expect(batch?.messages.map((message) => message.subject)).toEqual(['instruction'])
      }
      // Recovery sees the committed read but no live check result.
      messageWaiters.notify(mailbox)
      await waiting
      expect(reconsiderWorkerRest(db, dispatchId, deps)).toBe(state === 'unread')
      expect(reports()).toHaveLength(state === 'unread' ? 1 : 0)
      expect(finish('next', state === 'taken' ? 2 : 1)).toBe(state === 'taken')
      expect(reports()).toHaveLength(1)
    }
  )

  it.each(['cancel', 'notify', 'new finish'])(
    'uses an earlier filtered take only for the finish it superseded (%s)',
    async (end) => {
      const { dispatchId, leadRunId, messageWaiters, mailbox, reports, start, finish } =
        await setupRunWait()
      const first = start(false, 'status')
      await first.ready
      const other = start(true, 'escalation')
      await other.ready
      expect(finish('held', 1)).toBe(false)
      await harness.call(
        'orchestration.send',
        {
          from: 'term_coord',
          to: `dispatch:${dispatchId}`,
          type: 'status',
          subject: 'instruction'
        },
        ctx
      )
      messageWaiters.notifyRouted(mailbox, ['status'])
      await expect(first.result).resolves.toMatchObject({ messages: [{ subject: 'instruction' }] })
      expect(readCoordinatorMailSnapshot(db, dispatchId).mailTaken).toBe(2)
      if (end === 'new finish') {
        expect(finish('after instruction', 2)).toBe(false)
        db.messages.insertMessage({
          from: 'term_coord',
          to: `dispatch:${dispatchId}`,
          subject: 'direct',
          runId: db.dispatches.getDispatchContextById(dispatchId)!.run_id
        })
        await expect(check(WORKER_HANDLE, ctx, { dispatch: dispatchId })).resolves.toMatchObject({
          messages: [{ subject: 'direct' }]
        })
        expect(readCoordinatorMailSnapshot(db, dispatchId).mailTaken).toBe(3)
      }
      if (end === 'notify') {
        db.messages.insertMessage({
          from: 'term_helper',
          to: mailbox,
          type: 'escalation',
          subject: 'help',
          runId: leadRunId
        })
        messageWaiters.notifyRouted(mailbox, ['escalation'])
        await expect(other.result).resolves.toMatchObject({ messages: [{ subject: 'help' }] })
      } else {
        messageWaiters.cancel(mailbox)
        await expect(other.result).resolves.toMatchObject({ cancelled: true })
      }
      expect(reports()).toHaveLength(end === 'new finish' ? 1 : 0)
    }
  )

  const runOutcomes = [
    'peek',
    'fenced',
    'take',
    'take during Dispatch wait',
    'peek and take',
    'child mail',
    'reminted peek'
  ] as const
  it.each(runOutcomes)(
    'decides a held finish when the notified Run check ends with %s',
    async (outcome) => {
      const { dispatchId, leadRunId, messageWaiters, mailbox, deps, reports, start, finish } =
        await setupRunWait()
      if (outcome === 'reminted peek') {
        liveHandle = REISSUED_HANDLE
      }
      const first = start(outcome.includes('peek'))
      await first.ready
      const second = outcome === 'peek and take' ? start(false) : undefined
      await second?.ready
      const address = `dispatch:${dispatchId}`
      const concurrent =
        outcome === 'take during Dispatch wait'
          ? messageWaiters.wait(address, { named: true })
          : undefined
      expect(finish('held', 1)).toBe(false)
      if (outcome === 'child mail' || outcome === 'reminted peek') {
        db.messages.insertMessage({
          from: 'term_helper',
          to: mailbox,
          subject: 'waiting',
          runId: leadRunId
        })
      } else {
        await harness.call(
          'orchestration.send',
          { from: 'term_coord', to: `dispatch:${dispatchId}`, subject: 'waiting' },
          ctx
        )
      }
      messageWaiters.notify(mailbox)
      if (outcome === 'fenced') {
        db.runBindings.bindRun({
          runId: leadRunId,
          coordinatorHandle: SUCCESSOR_HANDLE,
          coordinatorPaneKey: 'tab_next:55555555-5555-4555-8555-555555555555'
        })
        await expect(first.result).rejects.toMatchObject({ code: 'consumer_fenced' })
      } else {
        await expect(first.result).resolves.toMatchObject({ messages: [{ subject: 'waiting' }] })
        await second?.result
      }
      if (concurrent) {
        messageWaiters.cancel(address)
        await concurrent
      }
      const consumed = outcome.includes('take')
      expect(readCoordinatorMailSnapshot(db, dispatchId).mailTaken).toBe(consumed ? 2 : 1)
      expect(db.inbox.getUnreadMessages(mailbox)).toHaveLength(
        consumed || outcome === 'child mail' ? 0 : 1
      )
      expect(reports()).toHaveLength(consumed ? 0 : 1)
      expect([...deps.redirectedMailWaits!.release(mailbox)]).toEqual([])
      if (consumed) {
        const later = messageWaiters.wait(address, { named: true })
        messageWaiters.cancel(address)
        await later
        expect(reports()).toHaveLength(0)
        expect(finish('after instruction', 2)).toBe(true)
        expect(finish('still quiet', 2)).toBe(false)
      }
    }
  )

  it('credits redirected group mail only after the lead takes its own copy', async () => {
    const { dispatchId, leadRunId } = setup()
    await harness.call(
      'orchestration.send',
      { from: 'term_coord', to: '@all', subject: 'group' },
      ctx
    )
    expect(readCoordinatorMailSnapshot(db, dispatchId).mailTaken).toBe(0)
    await expect(check(WORKER_HANDLE, ctx, { run: leadRunId })).resolves.toMatchObject({
      messages: [{ subject: 'group' }]
    })
    expect(readCoordinatorMailSnapshot(db, dispatchId).mailTaken).toBe(1)
  })

  it('does not credit a reused terminal when the group recipient lacks a recorded process', async () => {
    const { dispatchId, leadRunId } = setup()
    db.db
      .prepare('UPDATE dispatch_contexts SET process_incarnation = NULL WHERE id = ?')
      .run(dispatchId)
    paneIncarnation = REPLACEMENT
    await harness.call(
      'orchestration.send',
      { from: 'term_coord', to: '@all', subject: 'group' },
      ctx
    )
    await expect(check(WORKER_HANDLE, ctx, { run: leadRunId })).resolves.toMatchObject({
      messages: [{ subject: 'group' }]
    })
    expect(readCoordinatorMailSnapshot(db, dispatchId).mailTaken).toBe(0)
  })

  it.each([
    ['the same process with a new handle', REISSUED_HANDLE, INCARNATION, 1],
    ['a replacement with the original handle', WORKER_HANDLE, REPLACEMENT, 0],
    ['a replacement with a new handle', REISSUED_HANDLE, REPLACEMENT, 0]
  ] as const)(
    'attributes redirected mail on first read by %s',
    async (_, handle, process, count) => {
      const { dispatchId, leadRunId } = setup()
      await harness.call(
        'orchestration.send',
        {
          from: 'term_coord',
          to: `dispatch:${dispatchId}`,
          subject: 'follow-up',
          body: 'redirected'
        },
        ctx
      )

      liveHandle = handle
      paneIncarnation = process
      const checked = await check(handle, ctx, { run: leadRunId })
      expect(checkedBodies(checked)).toEqual(['redirected'])
      expect(readCoordinatorMailSnapshot(db, dispatchId).mailTaken).toBe(count)
    }
  )

  it.each([
    ['take', {}],
    ['peek', { peek: true }],
    ['history', { all: true }]
  ])(
    'leaves residual mail unread for a replacement process on the same handle (%s)',
    async (_label, mode) => {
      const { dispatchId, leadRunId } = setup()
      paneIncarnation = REPLACEMENT

      const checked = await check(WORKER_HANDLE, ctx, mode)

      expect(checked).toMatchObject({ runId: leadRunId })
      expect(checkedBodies(checked)).not.toContain('Pre-bind instructions')
      expect(residualUnread(dispatchId)).toBe(true)
    }
  )

  it('fences a recovered lead whose process was replaced while it waited on its Run', async () => {
    setup()
    liveHandle = REISSUED_HANDLE
    // The first check drains the residual mail, so the next one waits on the Run.
    await check(WORKER_HANDLE, staleEnv())
    vi.spyOn(runtime, 'waitForMessage').mockImplementation(async () => {
      paneIncarnation = REPLACEMENT
      return 'timed_out'
    })

    // A plain timeout here would tell the replaced caller it still holds the Run's mailbox.
    await expect(check(WORKER_HANDLE, staleEnv(), { wait: true })).rejects.toMatchObject({
      code: 'consumer_fenced'
    })
  })

  describe('after a successor Dispatch took the pane and bound its Run', () => {
    /** The stale handle's Dispatch finished; a new worker process in the same pane runs a successor
     *  Dispatch with its own pre-bind mail, then binds a Run of its own. */
    function setupSuccessor(): { successorId: string; successorRunId: string } {
      const { dispatchId } = setupDispatch()
      db.db
        .prepare("UPDATE dispatch_contexts SET status = 'completed' WHERE id = ?")
        .run(dispatchId)
      liveHandle = SUCCESSOR_HANDLE
      paneIncarnation = SUCCESSOR_INCARNATION
      const successor = createRootDispatch(
        db,
        db.tasks.createTask({ spec: 'successor lead' }).id,
        SUCCESSOR_HANDLE,
        WORKER_PANE,
        undefined,
        SUCCESSOR_INCARNATION
      )
      db.db
        .prepare('UPDATE dispatch_contexts SET host_scope = ? WHERE id = ?')
        .run(HOST_SCOPE, successor.id)
      db.messages.insertMessage({
        from: 'term_coord',
        to: `dispatch:${successor.id}`,
        subject: 'successor',
        body: 'Successor instructions',
        runId: successor.run_id
      })
      const successorRunId = db.runs.createRun({
        objective: 'successor Run',
        coordinatorHandle: SUCCESSOR_HANDLE,
        coordinatorPaneKey: WORKER_PANE
      }).id
      return { successorId: successor.id, successorRunId }
    }

    const successorUnread = (successorId: string) =>
      db.inbox
        .getUnreadMessages(`dispatch:${successorId}`)
        .some((m) => m.body === 'Successor instructions')

    it.each([
      ['implicitly bound', () => ({})],
      ['naming the Run', (runId: string) => ({ run: runId })]
    ])(
      'refuses the stale handle without reading the successor mail (%s)',
      async (_label, extra) => {
        const { successorId, successorRunId } = setupSuccessor()

        await expect(check(WORKER_HANDLE, staleEnv(), extra(successorRunId))).rejects.toMatchObject(
          { code: 'dispatch_inactive' }
        )
        expect(successorUnread(successorId)).toBe(true)
      }
    )
  })
})
