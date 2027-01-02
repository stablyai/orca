import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { formatOrcaSessionAddress } from '#shared/agent-session/identity/orca-session-address'
import { testOrcaSessionId } from '#shared/agent-session/identity/orca-session-address-test-fixture'
import { refuseUnclassified } from '#shared/agent-session/failures/agent-session-wire-refusals'
import { orchestrationMailNotice } from '#shared/agent-session/journal/agent-session-message-source'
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
import { createRootDispatch } from '../../db/root-dispatch-test-fixture'
import { observeWorkerEnd } from '../../workers/lifecycle/worker-exit-observation'
import {
  reportWorkerStopsAcrossRestart,
  type RestartWorkerStopReportDeps
} from '../../workers/turn-stops/restart-worker-stop-report'
import { observeWorker } from '../../workers/turn-stops/worker-presence-report'
import { sendWorkerReport, stopReportId } from '../../workers/turn-stops/worker-turn-stop-report'
import {
  offerMailToAnyAgent,
  offerRestoredMailOnlyToRunningAgent,
  restoredMailNeedsRunningAgent
} from '../structured-pointer/restored-mail-admission'

const WORKER = testOrcaSessionId('a5adbf3e-1505-4230-9cf7-453cde2d626a')
const WORKER_ADDRESS = formatOrcaSessionAddress(WORKER)
const SECOND_COORDINATOR = testOrcaSessionId('b6becf4f-2616-5341-ad08-564def3e737b')

class Runtime extends OrcaRuntimeService {
  constructor() {
    super()
    this.parts.orchestration.orchestrationDbPath = () => join(directory, 'orchestration.sqlite')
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
      this.parts.workers.workerTurnStopReportDeps
    )
  }

  reconcileWorkerStops(
    db: OrchestrationDb,
    chats: RestartWorkerStopReportDeps['chats'] = null
  ): Promise<void> {
    return reportWorkerStopsAcrossRestart({
      db,
      reportDeps: this.parts.workers.workerTurnStopReportDeps,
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
      this.parts.workers.workerTurnStopReportDeps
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
      this.parts.workers.workerTurnStopReportDeps
    )
  }

  observeTurn(db: OrchestrationDb, dispatch: DispatchContextRow, turn: 'begins' | 'ends'): void {
    const from = dispatch.assignee_handle ?? WORKER_ADDRESS
    observeWorker(
      db,
      { kind: 'local', dispatch },
      turn === 'begins'
        ? { presence: 'working' }
        : {
            presence: 'at-rest',
            fence: 'turn:1',
            legacyStopKey: 'turn:1',
            rest: { from, reason: 'finished', lastOutput: undefined }
          },
      this.parts.workers.workerTurnStopReportDeps
    )
  }

  pointerDeliveries() {
    return this.parts.mail.orchestrationMailboxPointerDelivery
  }

  pendingRetries(): number {
    return this.parts.mail.mailPointerRepointScheduler.pendingCount
  }

  stopMail(): void {
    this.parts.mail.mailPointerRepointScheduler.clear()
    this.parts.mail.stopRestoredMailRedrive()
  }

  redeliver(mailbox: string): Promise<void> {
    return new Promise((resolve) => {
      this.parts.mail.orchestrationStructuredMailboxPointerDelivery.deliverForHandle(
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
  runtime.parts.crew.setOrchestrationDb(db)
  const run = db.runs.createRun({
    objective: 'Coordinate an idle chat',
    coordinatorHandle: null,
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: testOrcaSessionId(HOST_TEST_SESSION)
  })
  const coordinator = testOrcaSessionId(HOST_TEST_SESSION)
  const lead = db.tasks.createTask({ spec: 'Coordinate the worker', runId: run.id })
  const creator = createRootDispatch(db, lead.id, formatOrcaSessionAddress(coordinator))
  const task = db.tasks.createTask({ spec: 'Check worker exit', runId: run.id })
  dispatch = db.dispatches.createDispatchContext({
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
  const [escalation] = db.inbox.getAllMessages(mailbox)
  expect(escalation?.delivered_at).toBeTruthy()
  await vi.waitFor(() => expect(runtime.pendingRetries()).toBe(0), { timeout: 3_000 })
  expect(rig.dispatch.mock.calls).toHaveLength(1)
  expect(db.inbox.getAllMessages(mailbox).map(({ type }) => type)).toEqual(['escalation'])
  const notice = orchestrationMailNotice(rig.dispatch.mock.calls[0]?.[0].body.from)
  expect(notice?.messages.map(({ messageId }) => messageId)).toEqual([escalation?.id])
  await runtime.redeliver(mailbox)
  expect(rig.dispatch.mock.calls).toHaveLength(1)
}

it.each([
  ['refused', refuseUnclassified('agent_session_operation_capacity', 'Try again shortly')],
  ['unattached', AGENT_SESSION_NOT_ATTACHED]
] as const)('retries an idle chat’s %s admission exactly once', async (_label, refusal) => {
  const send = vi.spyOn(rig.host, 'send').mockImplementationOnce(async () => {
    expect(db.inbox.getAllMessages(mailbox)[0]?.delivered_at).toBeNull()
    return { ok: false, refusal }
  })
  runtime.report(db, dispatch)
  await expectOneWake()
  expect(send).toHaveBeenCalledTimes(2)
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
  db.runs.unbindOtherRunsForCoordinator(
    { orcaSessionId: testOrcaSessionId(HOST_TEST_SESSION), terminalHandle: null, paneKey: null },
    ''
  )
  await vi.waitFor(() => expect(runtime.pendingRetries()).toBe(0), { timeout: 3_000 })
  expect(rig.dispatch.mock.calls).toHaveLength(0)

  db.runBindings.bindRun({
    runId: dispatch.run_id,
    coordinatorHandle: null,
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: SECOND_COORDINATOR
  })
  await expectOneWake()
  expect(rig.dispatch.mock.calls[0]?.[0].sessionId).toBe(SECOND_COORDINATOR)
})

it('tells of a worker that stopped on a full disk once there is room, but not if it went on', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const other = db.dispatches.createDispatchContext({
    taskId: db.tasks.createTask({ spec: 'Check another exit', runId: dispatch.run_id }).id,
    assigneeHandle: formatOrcaSessionAddress(SECOND_COORDINATOR),
    creator: { kind: 'session', orcaSessionId: testOrcaSessionId(HOST_TEST_SESSION) },
    maxDepth: 10
  })
  const workers = [dispatch, other]
  workers.forEach((worker) => runtime.observeTurn(db, worker, 'begins'))
  const tables = ['messages', 'worker_presence']
  for (const write of ['INSERT', 'UPDATE']) {
    for (const table of tables) {
      db.db.exec(`CREATE TRIGGER full_${table}_${write} BEFORE ${write} ON ${table}
        BEGIN SELECT RAISE(ROLLBACK, 'database or disk is full'); END;`)
    }
  }
  workers.forEach((worker) => runtime.observeTurn(db, worker, 'ends'))
  await vi.advanceTimersByTimeAsync(2 * 60_000)
  runtime.observeTurn(db, other, 'begins')
  tables.forEach((table) =>
    db.db.exec(`DROP TRIGGER full_${table}_INSERT; DROP TRIGGER full_${table}_UPDATE;`)
  )

  await vi.advanceTimersByTimeAsync(24 * 60 * 60_000)
  const told = db.inbox.getAllMessages(mailbox)
  expect(told.map(({ from_handle, subject }) => [from_handle, subject])).toEqual([
    [WORKER_ADDRESS, 'Worker stopped without reporting']
  ])
})

async function acceptCard(index = 0) {
  await vi.waitFor(() => expect(rig.dispatch.mock.calls).toHaveLength(index + 1))
  const [card] = rig.dispatch.mock.calls[index]!
  await rig.settleAccepted(card.clientMessageId, `mail-${index}`)
  return orchestrationMailNotice(card.body.from)?.messages.map(({ messageId }) => messageId)
}

it.each(['accepted', 'refused', 'unavailable', 'new mail'] as const)(
  'isolates a restored Item reminder when %s',
  async (outcome) => {
    const to = formatOrcaSessionAddress(testOrcaSessionId(HOST_TEST_SESSION))
    const handoff = () =>
      db.messages.insertMessage({
        from: WORKER_ADDRESS,
        to,
        type: 'handoff',
        subject: 'Other work',
        body: 'Other work'
      })
    await vi.waitFor(() => expect(rig.host.reads.agentRunning(HOST_TEST_SESSION)).toBe(true))
    const other = handoff()
    offerRestoredMailOnlyToRunningAgent(to)
    try {
      if (outcome === 'new mail') {
        const fresh = handoff()
        runtime.parts.mail.notifyMessageArrived(to, 'handoff')
        expect(await acceptCard()).toContain(fresh.id)
        expect(db.inbox.getMessageById(fresh.id)?.delivered_at).toBeTruthy()
        expect(restoredMailNeedsRunningAgent(to)).toBe(false)
        return
      }
      const reminder = db.messages.insertMessage({
        from: 'orca:items',
        to,
        type: 'status',
        orcaAuthored: 'item-mail',
        subject: 'Reminder',
        body: 'Check thread'
      })
      if (outcome === 'unavailable') {
        setStructuredAgentSessionHost(null)
        try {
          await runtime.parts.mail.wakeItemReminder(to, reminder.id)
          expect(runtime.pendingRetries()).toBe(0)
          expect(restoredMailNeedsRunningAgent(to)).toBe(true)
          expect(db.inbox.getMessageById(other.id)?.delivered_at).toBeNull()
          expect(db.inbox.getMessageById(reminder.id)?.delivered_at).toBeNull()
        } finally {
          setStructuredAgentSessionHost(rig.host)
        }
        return
      }
      if (outcome === 'refused') {
        vi.spyOn(rig.host, 'send').mockImplementationOnce(async () => ({
          ok: false,
          refusal: AGENT_SESSION_NOT_ATTACHED
        }))
      }
      const wake = runtime.parts.mail.wakeItemReminder(to, reminder.id)
      if (outcome === 'accepted') {
        expect(await acceptCard()).toEqual([reminder.id])
      }
      await wake
      expect(restoredMailNeedsRunningAgent(to)).toBe(true)
      expect(db.inbox.getMessageById(other.id)?.delivered_at).toBeNull()
      expect(runtime.pendingRetries()).toBe(0)
      if (outcome === 'refused') {
        expect(db.inbox.getMessageById(reminder.id)?.delivered_at).toBeNull()
        expect(rig.dispatch.mock.calls).toHaveLength(0)
        const fresh = handoff()
        runtime.parts.mail.notifyMessageArrived(to, 'handoff')
        expect(await acceptCard()).toEqual([other.id])
        expect(await acceptCard(1)).toEqual([reminder.id])
        expect(await acceptCard(2)).toEqual([fresh.id])
        expect(db.inbox.getMessageById(fresh.id)?.delivered_at).toBeTruthy()
        expect(restoredMailNeedsRunningAgent(to)).toBe(false)
      } else {
        expect(db.inbox.getMessageById(reminder.id)?.delivered_at).toBeTruthy()
        await runtime.parts.mail.wakeItemReminder(to, reminder.id)
        expect(rig.dispatch.mock.calls).toHaveLength(1)
        expect(db.inbox.getMessageById(other.id)?.delivered_at).toBeNull()
      }
    } finally {
      offerMailToAnyAgent(to)
    }
  }
)
