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
  HOST_TEST_SESSION
} from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { AGENT_SESSION_NOT_ATTACHED } from '../../../../native-chat/agent-session-wire/operations/structured-agent-session-mutation-refusals'
import { OrcaRuntimeService } from '../../../orca-runtime'
import { OrchestrationDb } from '../../db/orchestration-db'
import type { DispatchContextRow } from '../../db/orchestration-records'
import { createRootDispatch } from '../../db/root-dispatch-test-fixture'
import { sendWorkerReport, stopReportId } from '../../workers/turn-stops/worker-turn-stop-report'

const WORKER = testOrcaSessionId('a5adbf3e-1505-4230-9cf7-453cde2d626a')
const WORKER_ADDRESS = formatOrcaSessionAddress(WORKER)

class Runtime extends OrcaRuntimeService {
  report(db: OrchestrationDb, dispatch: DispatchContextRow): void {
    sendWorkerReport(
      db,
      { kind: 'local', dispatch },
      { reason: 'exited', from: WORKER_ADDRESS, lastOutput: undefined },
      stopReportId(dispatch.id, 'exit'),
      this.workerTurnStopReportDeps
    )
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
  expect(runtime.pendingRetries()).toBe(0)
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
