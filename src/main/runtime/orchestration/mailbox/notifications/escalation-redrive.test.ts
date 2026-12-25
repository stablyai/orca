import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { formatOrcaSessionAddress } from '../../../../../shared/agent-session/identity/orca-session-address'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { refuseUnclassified } from '../../../../../shared/agent-session/failures/agent-session-wire-refusals'
import { orchestrationMailNotice } from '../../../../../shared/agent-session/journal/agent-session-message-source'
import { setStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  HOST_TEST_NOW,
  HOST_TEST_SESSION,
  hostTestAttachParams,
  hostTestOperationId
} from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER,
  type QueuedMessageTestRig
} from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { AGENT_SESSION_NOT_ATTACHED } from '../../../../native-chat/agent-session-wire/operations/structured-agent-session-mutation-refusals'
import { OrcaRuntimeService } from '../../../orca-runtime'
import { OrchestrationDb } from '../../db/orchestration-db'
import type { DispatchContextRow } from '../../db/orchestration-records'
import { handOverCoordinatorChatRuns } from '../../db/runs/run-coordinator-handover'
import { createRootDispatch } from '../../db/root-dispatch-test-fixture'
import {
  readWorkerPresence,
  writeWorkerPresence
} from '../../db/worker-presence/worker-presence-store'
import { observeWorkerEnd } from '../../workers/lifecycle/worker-exit-observation'
import {
  reportWorkerStopsAcrossRestart,
  type RestartWorkerStopReportDeps
} from '../../workers/turn-stops/restart-worker-stop-report'
import { observeWorker } from '../../workers/turn-stops/worker-presence-report'
import { sendWorkerReport, stopReportId } from '../../workers/turn-stops/worker-turn-stop-report'

const WORKER = testOrcaSessionId('a5adbf3e-1505-4230-9cf7-453cde2d626a')
const WORKER_ADDRESS = formatOrcaSessionAddress(WORKER)
const UNOWNED_WORKER_ADDRESS = formatOrcaSessionAddress(
  testOrcaSessionId('c7cfde50-3727-6452-be19-675ef04f848c')
)
const SECOND_COORDINATOR = testOrcaSessionId('b6becf4f-2616-5341-ad08-564def3e737b')

class Runtime extends OrcaRuntimeService {
  protected override orchestrationDbPath(): string {
    return join(directory, 'orchestration.sqlite')
  }

  observeEndedWorker(db: OrchestrationDb, dispatch: DispatchContextRow): void {
    observeWorkerEnd(
      db,
      'runtime-before-restart',
      dispatch,
      {
        fence: 'exit:before-restart',
        from: WORKER_ADDRESS,
        error: 'Worker exited',
        options: { workerProcessExited: true },
        processExited: true,
        gone: { reason: 'exited', lastOutput: undefined }
      },
      this.workerTurnStopReportDeps
    )
  }

  reconcileWorkerStops(
    db: OrchestrationDb,
    chats: RestartWorkerStopReportDeps['chats'] = null
  ): Promise<void> {
    return reportWorkerStopsAcrossRestart({
      db,
      reportDeps: this.workerTurnStopReportDeps,
      reportRestingPane: async () => {},
      reportUnconfirmedStart: async () => {},
      chats
    })
  }

  report(db: OrchestrationDb, dispatch: DispatchContextRow): void {
    sendWorkerReport(
      db,
      { kind: 'local', dispatch },
      { reason: 'exited', from: WORKER_ADDRESS, lastOutput: undefined },
      stopReportId(dispatch.id, 'exit'),
      this.workerTurnStopReportDeps
    )
  }

  observeGone(db: OrchestrationDb, dispatch: DispatchContextRow): void {
    observeWorker(
      db,
      { kind: 'local', dispatch },
      {
        presence: 'gone',
        fence: 'exit:1',
        legacyStopKey: 'exit:1',
        gone: {
          reason: 'exited',
          from: dispatch.assignee_handle ?? WORKER_ADDRESS,
          lastOutput: undefined
        }
      },
      this.workerTurnStopReportDeps
    )
  }

  pointerDeliveries() {
    return this.orchestrationMailboxPointerDelivery
  }

  pendingRetries(): number {
    return this.mailPointerRepointScheduler.pendingCount
  }

  stopMail(): void {
    this.mailPointerRepointScheduler.clear()
    this.stopRestoredMailRedrive()
  }

  redeliver(mailbox: string): Promise<void> {
    return new Promise((resolve) => {
      this.orchestrationStructuredMailboxPointerDelivery.deliverForHandle(
        mailbox,
        undefined,
        resolve
      )
    })
  }
}

let db: OrchestrationDb
let runtime: Runtime
let rig: QueuedMessageTestRig
let directory: string
let dispatch: DispatchContextRow
let mailbox: string

beforeEach(async () => {
  vi.spyOn(Date, 'now').mockReturnValue(HOST_TEST_NOW)
  directory = await mkdtemp(join(tmpdir(), 'orca-escalation-redrive-'))
  db = new OrchestrationDb(join(directory, 'orchestration.sqlite'))
  rig = await createQueuedMessageTestRig({ restartable: true })
  setStructuredAgentSessionHost(rig.host)
  await rig.store.setSessionTabVisibility(HOST_TEST_SESSION, true)
  runtime = new Runtime()
  runtime.setOrchestrationDb(db)
  const run = db.createRun({
    objective: 'Coordinate an idle chat',
    coordinatorHandle: null,
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: testOrcaSessionId(HOST_TEST_SESSION)
  })
  const coordinator = testOrcaSessionId(HOST_TEST_SESSION)
  const lead = db.createTask({ spec: 'Coordinate the worker', runId: run.id })
  const creator = createRootDispatch(db, lead.id, formatOrcaSessionAddress(coordinator))
  const task = db.createTask({ spec: 'Check worker exit', runId: run.id })
  dispatch = db.createDispatchContext({
    taskId: task.id,
    assigneeHandle: WORKER_ADDRESS,
    creator: { kind: 'session', orcaSessionId: coordinator },
    maxDepth: 10
  })
  mailbox = `dispatch:${creator.id}`
})

afterEach(async () => {
  runtime?.stopMail()
  vi.useRealTimers()
  setStructuredAgentSessionHost(null)
  await rig?.dispose()
  db?.close()
  await rm(directory, { recursive: true })
  vi.restoreAllMocks()
})

async function expectOneWake(): Promise<void> {
  await vi.waitFor(
    () => {
      expect(rig.dispatch.mock.calls).toHaveLength(1)
    },
    { timeout: 6_000 }
  )
  const [escalation] = db.getAllMessages(mailbox)
  expect(escalation?.delivered_at).toBeTruthy()
  await vi.waitFor(() => expect(runtime.pendingRetries()).toBe(0), { timeout: 3_000 })
  expect(rig.dispatch.mock.calls).toHaveLength(1)
  expect(db.getAllMessages(mailbox).map(({ type }) => type)).toEqual(['escalation'])
  const notice = orchestrationMailNotice(rig.dispatch.mock.calls[0]?.[0].body.from)
  expect(notice?.messages.map(({ messageId }) => messageId)).toEqual([escalation?.id])
  await runtime.redeliver(mailbox)
  expect(rig.dispatch.mock.calls).toHaveLength(1)
}

it.each(['notifyMessageArrived', 'deliverPendingMessagesForHandle'] as const)(
  'wakes the coordinator after %s throws following commit',
  async (method) => {
    vi.spyOn(runtime, method).mockImplementationOnce(() => {
      throw new Error('transient notification error')
    })
    runtime.report(db, dispatch)
    expect(db.getAllMessages(mailbox)).toHaveLength(1)
    await expectOneWake()
  }
)

it.each([
  ['refused', refuseUnclassified('agent_session_operation_capacity', 'Try again shortly')],
  ['unattached', AGENT_SESSION_NOT_ATTACHED]
] as const)('retries an idle chat’s %s admission exactly once', async (_label, refusal) => {
  const send = vi.spyOn(rig.host, 'send').mockImplementationOnce(async () => {
    expect(db.getAllMessages(mailbox)[0]?.delivered_at).toBeNull()
    return { ok: false, refusal }
  })
  runtime.report(db, dispatch)
  await expectOneWake()
  expect(send).toHaveBeenCalledTimes(2)
})

it('ends a refused escalation retry after the Run loses its coordinator', async () => {
  const send = vi.spyOn(rig.host, 'send').mockResolvedValue({
    ok: false,
    refusal: AGENT_SESSION_NOT_ATTACHED
  })
  mailbox = `run:${dispatch.run_id}`
  runtime.report(db, { ...dispatch, creator_dispatch_id: null })
  await vi.waitFor(() => {
    expect(send).toHaveBeenCalledTimes(1)
    expect(runtime.pendingRetries()).toBe(2)
  })
  const coordinator = testOrcaSessionId(HOST_TEST_SESSION)
  db.unbindOtherRunsForCoordinator(
    { orcaSessionId: coordinator, terminalHandle: null, paneKey: null },
    ''
  )
  await vi.waitFor(() => expect(runtime.pendingRetries()).toBe(0), { timeout: 3_000 })
  expect(send).toHaveBeenCalledTimes(1)
  expect(db.getAllMessages(mailbox)[0]?.delivered_at).toBeNull()
})

it('retries a refused escalation after clearing its reservation fails once', async () => {
  vi.spyOn(db, 'releaseStructuredMailSend').mockImplementationOnce(() => {
    throw new Error('transient reservation delete error')
  })
  vi.spyOn(rig.host, 'send').mockResolvedValueOnce({
    ok: false,
    refusal: AGENT_SESSION_NOT_ATTACHED
  })
  runtime.report(db, dispatch)
  await expectOneWake()
})

it('keeps retrying a refused escalation addressed to an active creator when the Run unbinds', async () => {
  vi.spyOn(rig.host, 'send').mockResolvedValueOnce({
    ok: false,
    refusal: AGENT_SESSION_NOT_ATTACHED
  })
  runtime.report(db, dispatch)
  await vi.waitFor(() => expect(runtime.pendingRetries()).toBe(1))
  db.unbindOtherRunsForCoordinator(
    { orcaSessionId: testOrcaSessionId(HOST_TEST_SESSION), terminalHandle: null, paneKey: null },
    ''
  )
  await expectOneWake()
})

async function attachSecondCoordinator(): Promise<void> {
  expect(
    await rig.host.attach(
      QUEUED_RIG_CALLER,
      hostTestAttachParams(null, {
        envelope: {
          sessionId: SECOND_COORDINATOR,
          clientOperationId: hostTestOperationId(),
          expectedRuntimeFence: null,
          payloadFingerprint: ''
        }
      })
    )
  ).toMatchObject({ ok: true })
  await rig.store.setSessionTabVisibility(SECOND_COORDINATOR, true)
}

it('wakes a coordinator that attaches after a worker exited with no coordinator', async () => {
  const run = db.createRun({
    objective: 'Run without coordinator yet',
    coordinatorHandle: null,
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: null
  })
  const task = db.createTask({ spec: 'Exit while unowned', runId: run.id })
  const unownedDispatch = db.createDispatchContext({
    taskId: task.id,
    assigneeHandle: UNOWNED_WORKER_ADDRESS,
    creator: { kind: 'system' },
    maxDepth: 10
  })
  mailbox = `run:${run.id}`
  runtime.observeGone(db, unownedDispatch)
  await vi.waitFor(() => expect(runtime.pendingRetries()).toBe(0), { timeout: 3_000 })
  expect(rig.dispatch.mock.calls).toHaveLength(0)

  db.bindRun({
    runId: run.id,
    coordinatorHandle: null,
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: testOrcaSessionId(HOST_TEST_SESSION)
  })
  await expectOneWake()
})

it('redrives a retained undecided gone presence row when a coordinator attaches', async () => {
  const run = db.createRun({
    objective: 'Run with retained gone presence',
    coordinatorHandle: null,
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: null
  })
  const task = db.createTask({ spec: 'Retained gone worker', runId: run.id })
  const unownedDispatch = db.createDispatchContext({
    taskId: task.id,
    assigneeHandle: UNOWNED_WORKER_ADDRESS,
    creator: { kind: 'system' },
    maxDepth: 10
  })
  mailbox = `run:${run.id}`
  writeWorkerPresence(db, unownedDispatch.id, {
    presence: 'gone',
    generation: 1,
    fence: 'exit:retained',
    report: JSON.stringify({
      reason: 'exited',
      from: UNOWNED_WORKER_ADDRESS,
      legacyStopKey: 'exit:retained'
    }),
    reportedGeneration: null,
    reportedMailCount: null
  })
  expect(db.getAllMessages(mailbox)).toHaveLength(0)

  db.bindRun({
    runId: run.id,
    coordinatorHandle: null,
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: testOrcaSessionId(HOST_TEST_SESSION)
  })
  await expectOneWake()
})

it('retries a retained gone report after its startup resend rolls back', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const failMailWrites = (database: OrchestrationDb) =>
    database.db.exec(`CREATE TEMP TRIGGER fail_gone_report BEFORE INSERT ON messages
      BEGIN SELECT RAISE(ROLLBACK, 'transient gone report write failure'); END`)

  failMailWrites(db)
  runtime.observeEndedWorker(db, dispatch)
  expect(runtime.pendingRetries()).toBe(1)
  await runtime.maintainOrchestrationDbForQuit(false)
  expect(runtime.pendingRetries()).toBe(0)
  expect(vi.getTimerCount()).toBe(0)
  db.close()

  db = new OrchestrationDb(join(directory, 'orchestration.sqlite'))
  runtime = new Runtime()
  runtime.setOrchestrationDb(db)
  expect(db.getDispatchContextById(dispatch.id)?.status).toBe('failed')
  failMailWrites(db)
  await runtime.reconcileWorkerStops(db)
  expect(db.getAllMessages(mailbox)).toHaveLength(0)
  expect(runtime.pendingRetries()).toBe(1)

  db.db.exec('DROP TRIGGER fail_gone_report')
  await vi.advanceTimersByTimeAsync(60_000)
  expect(db.getAllMessages(mailbox)).toMatchObject([
    { type: 'escalation', payload: expect.stringContaining(`"dispatchId":"${dispatch.id}"`) }
  ])
  expect(readWorkerPresence(db, dispatch.id)).toMatchObject({ presence: 'gone', report: null })
  await vi.advanceTimersByTimeAsync(120_000)
  expect(db.getAllMessages(mailbox)).toHaveLength(1)
  await runtime.maintainOrchestrationDbForQuit(false)
  expect(runtime.pendingRetries()).toBe(0)
})

it('retries a retained gone report after the database is unreadable during its startup resend', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  db.db.exec(`CREATE TEMP TRIGGER fail_gone_report BEFORE INSERT ON messages
    BEGIN SELECT RAISE(ROLLBACK, 'transient gone report write failure'); END`)
  runtime.observeEndedWorker(db, dispatch)
  runtime.stopMail()
  db.close()

  db = new OrchestrationDb(join(directory, 'orchestration.sqlite'))
  runtime = new Runtime()
  runtime.setOrchestrationDb(db)
  const unreadable = () => {
    throw new Error('transient read failure')
  }
  const laterRead = vi.spyOn(db, 'getDispatchContextById')
  const lookup = vi.spyOn(db, 'getMessageById').mockImplementation(() => {
    laterRead.mockImplementation(unreadable)
    return unreadable()
  })
  await runtime.reconcileWorkerStops(db)
  expect(lookup).toHaveBeenCalled()
  expect(runtime.pendingRetries()).toBe(1)

  // Still unreadable at the first retry, readable at the second.
  await vi.advanceTimersByTimeAsync(60_000)
  expect(runtime.pendingRetries()).toBe(1)
  lookup.mockRestore()
  laterRead.mockRestore()
  await vi.advanceTimersByTimeAsync(120_000)
  await expectOneWake()
  expect(db.getAllMessages(mailbox)).toMatchObject([
    { type: 'escalation', payload: expect.stringContaining(`"dispatchId":"${dispatch.id}"`) }
  ])
  expect(readWorkerPresence(db, dispatch.id)?.report).toBeNull()
})

it('retries a live gone report when its legacy lookup throws after settlement', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const readMessage = db.getMessageById.bind(db)
  const legacyId = stopReportId(dispatch.id, 'gone')
  const lookup = vi.spyOn(db, 'getMessageById').mockImplementation((id) => {
    if (id === legacyId) {
      throw new Error('transient legacy report read failure')
    }
    return readMessage(id)
  })
  expect(() => runtime.observeEndedWorker(db, dispatch)).toThrow(
    'transient legacy report read failure'
  )
  expect(db.getDispatchContextById(dispatch.id)?.status).toBe('failed')
  expect(db.getAllMessages(mailbox)).toHaveLength(0)
  expect(runtime.pendingRetries()).toBe(1)

  lookup.mockRestore()
  await vi.advanceTimersByTimeAsync(180_000)
  await expectOneWake()
  expect(db.getAllMessages(mailbox)).toMatchObject([
    { type: 'escalation', payload: expect.stringContaining(`"dispatchId":"${dispatch.id}"`) }
  ])
  expect(readWorkerPresence(db, dispatch.id)?.report).toBeNull()
})

it.each(['continued', 'exhausted', 'dismissed'])(
  'defers the cut worker report until retry is %s',
  async (outcome) => {
    const retry = Promise.withResolvers<boolean>()
    const waiting = Promise.withResolvers<void>()
    const report = runtime.reconcileWorkerStops(db, {
      cutByLastRun: new Set([WORKER]),
      lineageRoot: (id) => id,
      open: async () => {},
      lastOutput: () => undefined,
      offeredCuts: async () => new Map([[WORKER, { cause: 'quit', turnId: 'cut' }]]),
      cutOf: async (id, offered) => offered?.get(id) ?? null,
      startRetryResult: () => {
        waiting.resolve()
        return retry.promise
      }
    })
    await Promise.race([waiting.promise, report])
    expect(db.getAllMessages(mailbox)).toHaveLength(0)
    retry.resolve(outcome === 'continued')
    await report
    expect(db.getAllMessages(mailbox)).toHaveLength(outcome === 'continued' ? 0 : 1)
  }
)

it('retries a report first recorded for a cut chat when its startup send fails', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  db.db.exec(`CREATE TEMP TRIGGER fail_cut_report BEFORE INSERT ON messages
    BEGIN SELECT RAISE(ABORT, 'transient cut report write failure'); END`)
  await runtime.reconcileWorkerStops(db, {
    cutByLastRun: new Set([WORKER]),
    lineageRoot: (sessionId) => sessionId,
    open: async () => {},
    lastOutput: () => undefined,
    offeredCuts: async () => new Map(),
    cutOf: async () => ({ cause: 'crash', turnId: 'interrupted-turn' })
  })
  expect(db.getDispatchContextById(dispatch.id)?.status).toBe('dispatched')
  expect(db.getAllMessages(mailbox)).toHaveLength(0)
  expect(runtime.pendingRetries()).toBe(1)

  db.db.exec('DROP TRIGGER fail_cut_report')
  await vi.advanceTimersByTimeAsync(180_000)
  await expectOneWake()
  expect(db.getAllMessages(mailbox)).toMatchObject([
    { type: 'escalation', payload: expect.stringContaining(`"dispatchId":"${dispatch.id}"`) }
  ])
  expect(readWorkerPresence(db, dispatch.id)?.report).toBeNull()
})

it('offers a failed escalation to the replacement coordinator on takeover after retry stops', async () => {
  await attachSecondCoordinator()
  const originalSend = rig.host.send.bind(rig.host)
  const send = vi.spyOn(rig.host, 'send').mockImplementation(async (caller, params) => {
    if (params.envelope.sessionId === HOST_TEST_SESSION) {
      return { ok: false, refusal: AGENT_SESSION_NOT_ATTACHED }
    }
    return originalSend(caller, params)
  })
  mailbox = `run:${dispatch.run_id}`
  runtime.report(db, { ...dispatch, creator_dispatch_id: null })
  await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1))
  db.unbindOtherRunsForCoordinator(
    { orcaSessionId: testOrcaSessionId(HOST_TEST_SESSION), terminalHandle: null, paneKey: null },
    ''
  )
  await vi.waitFor(() => expect(runtime.pendingRetries()).toBe(0), { timeout: 3_000 })
  expect(rig.dispatch.mock.calls).toHaveLength(0)

  db.bindRun({
    runId: dispatch.run_id,
    coordinatorHandle: null,
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: SECOND_COORDINATOR
  })
  await expectOneWake()
  expect(rig.dispatch.mock.calls[0]?.[0].sessionId).toBe(SECOND_COORDINATOR)
})

it('offers a failed escalation to the new coordinator on chat handover', async () => {
  await attachSecondCoordinator()
  const originalSend = rig.host.send.bind(rig.host)
  const send = vi.spyOn(rig.host, 'send').mockImplementation(async (caller, params) => {
    if (params.envelope.sessionId === HOST_TEST_SESSION) {
      return { ok: false, refusal: AGENT_SESSION_NOT_ATTACHED }
    }
    return originalSend(caller, params)
  })
  mailbox = `run:${dispatch.run_id}`
  runtime.report(db, { ...dispatch, creator_dispatch_id: null })
  await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1))
  expect(rig.dispatch.mock.calls).toHaveLength(0)

  expect(
    handOverCoordinatorChatRuns(db, testOrcaSessionId(HOST_TEST_SESSION), SECOND_COORDINATOR)
  ).toBe(true)
  await expectOneWake()
  expect(rig.dispatch.mock.calls[0]?.[0].sessionId).toBe(SECOND_COORDINATOR)
})

it('delivers a failed escalation to a terminal coordinator that takes over the Run', async () => {
  const send = vi.spyOn(rig.host, 'send').mockResolvedValue({
    ok: false,
    refusal: AGENT_SESSION_NOT_ATTACHED
  })
  let deliveredCount = 0
  const deliverPointer = vi
    .spyOn(runtime.pointerDeliveries(), 'deliverForHandle')
    .mockImplementation((handle) => {
      const ids = db
        .getAllMessages(handle)
        .filter((m) => !m.delivered_at)
        .map((m) => m.id)
      if (ids.length > 0) {
        deliveredCount += 1
        db.markAsDelivered(ids, handle)
      }
    })
  mailbox = `run:${dispatch.run_id}`
  runtime.report(db, { ...dispatch, creator_dispatch_id: null })
  await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1))

  db.bindRun({
    runId: dispatch.run_id,
    coordinatorHandle: 'term_takeover',
    coordinatorPaneKey: 'tab_takeover:11111111-2222-3333-4444-555555555555',
    coordinatorOrcaSessionId: null
  })
  await vi.waitFor(() => {
    expect(deliveredCount).toBe(1)
  })
  expect(deliverPointer).toHaveBeenCalledWith(mailbox, expect.any(Set))
  expect(db.getAllMessages(mailbox)[0]?.delivered_at).toBeTruthy()
  await vi.waitFor(() => expect(runtime.pendingRetries()).toBe(0), { timeout: 3_000 })
  expect(deliveredCount).toBe(1)
})
