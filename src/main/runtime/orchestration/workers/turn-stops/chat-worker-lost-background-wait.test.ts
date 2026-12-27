import { afterEach, beforeEach, expect, it, vi } from 'vitest'

vi.mock('../../../../telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../../../../telemetry/cohort-classifier', () => ({ getCohortAtEmit: () => ({}) }))

import { AgentHookServer } from '../../../../agent-hooks/server/agent-hook-server'
import {
  HOST_TEST_NOW as TURN_END,
  HOST_TEST_THREAD as THREAD
} from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { setStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  formatOrcaSessionAddress,
  isOrcaSessionId
} from '../../../../../shared/agent-session/identity/orca-session-address'
import type { AgentSessionOwnerProbe } from '../../../../../shared/agent-session/lifecycle/leases/agent-session-lease-adjudication'
import { chatPaneKey } from '../../../../../shared/agent-session/view/structured-agent-session-projection'
import { StructuredAgentSessionLaunchContinuationOnce } from '../../../agent-session/lifecycle/structured-agent-session-launch-continuation'
import { OrchestrationDb } from '../../db/orchestration-db'
import { recordedBackgroundWait } from './chat-worker-background-fallback'
import { RestartWorkerStopReporter } from './restart-worker-stop-reporter'
import { WorkerBackgroundWaits } from './worker-background-waits'

const SESSION = '22222222-2222-4222-8222-222222222222'
const PANE = chatPaneKey(SESSION)

let db: OrchestrationDb
let server: AgentHookServer
let rig: QueuedMessageTestRig
let runId: string
let dispatchId: string
let ownerProbe: AgentSessionOwnerProbe

const statusRow = () => server.getStatusSnapshotForPane(PANE)[0] ?? null

beforeEach(async () => {
  if (!isOrcaSessionId(SESSION)) {
    throw new Error('test session id must be an Orca session id')
  }
  db = new OrchestrationDb(':memory:')
  runId = db.runs.createRun({
    objective: 'bg',
    coordinatorHandle: 'term_coordinator',
    coordinatorPaneKey: 'tab_c:11111111-1111-4111-8111-111111111111'
  }).id
  dispatchId = db.dispatches.createDispatchContext({
    taskId: db.tasks.createTask({ spec: 'watch CI', runId }).id,
    assigneeHandle: formatOrcaSessionAddress(SESSION),
    creator: { kind: 'system' },
    maxDepth: Number.MAX_SAFE_INTEGER
  }).id
  server = new AgentHookServer()
  ownerProbe = { outcome: 'pid-absent' }
  rig = await createQueuedMessageTestRig({
    sessionId: SESSION,
    restartable: true,
    probeOwner: async () => ownerProbe,
    hostDeps: {
      statusSink: {
        publish: (summary, subject) => server.ingestStructuredStatus(summary, subject),
        forget: (subject) => server.dropStructuredStatus(subject),
        publishChildWork: (subject, items, provider, authority) =>
          server.structuredChildWork.ingest(subject, items, provider, authority),
        readChildWork: (subject) => server.structuredChildWork.views(subject)
      }
    }
  })
  await rig.host.tabs.setSessionTabVisibility(SESSION, true)
})

afterEach(async () => {
  setStructuredAgentSessionHost(null)
  await rig.dispose()
  db.close()
})

function backgroundWaits(): WorkerBackgroundWaits {
  return new WorkerBackgroundWaits({
    getDb: () => db,
    isWaitingForMail: () => false,
    notify: () => {},
    readHookRow: statusRow,
    getHandle: () => null,
    getProcessIncarnation: () => null,
    setTimer: () => ({ cancel: () => {} })
  })
}

/** A real chat turn ends over a background task, then Orca crashes. */
async function crashWhileWaiting(): Promise<void> {
  const sent = await rig.workingSend()
  await rig.settleAccepted(sent, 'waiting')
  rig.providerEvents().appendItem(
    { provider: 'codex', threadId: THREAD, turnId: 'turn-waiting', ordinal: 1 },
    {
      kind: 'turn',
      turnId: 'turn-waiting',
      state: 'completed',
      outcome: 'success',
      startedAt: TURN_END - 1,
      completedAt: TURN_END
    },
    { turnScope: { kind: 'thread' } }
  )
  rig.host.publishChildWorkEvidence(
    SESSION,
    [
      {
        type: 'live',
        observedAt: TURN_END,
        child: {
          handle: { idKind: 'task_id', id: 'codex-command:primary:call-1' },
          kind: 'command',
          residency: 'background',
          state: 'working',
          description: 'gh pr checks 1 --watch',
          stoppable: true
        }
      }
    ],
    rig.providerEvents()
  )
  await eventually(() => expect(statusRow()).toMatchObject({ workingMode: 'monitoring' }))
  backgroundWaits().observe({
    kind: 'observed',
    paneKey: PANE,
    workspace: null,
    phase: 'working',
    at: TURN_END
  })
  expect(recordedBackgroundWait(db, dispatchId)).toMatchObject({ since: TURN_END, chat: true })
  await eventually(() =>
    expect(rig.store.getRecord(SESSION)?.lastTurn).toMatchObject({ state: 'settled' })
  )
  server = new AgentHookServer()
  await rig.crashRestartHostFromDisk()
  setStructuredAgentSessionHost(rig.host)
}

function reportRestart(
  launched: { cutByLastRun?: ReadonlySet<string>; goneCut?: Promise<ReadonlySet<string>> } = {}
): Promise<void> {
  const launch = new StructuredAgentSessionLaunchContinuationOnce()
  vi.spyOn(launch, 'done', 'get').mockResolvedValue({
    continued: new Set(),
    cutByLastRun: new Set(),
    automatic: true,
    goneCut: Promise.resolve(new Set()),
    ...launched
  })
  const waits = backgroundWaits()
  return new RestartWorkerStopReporter({
    runtimeId: 'test-runtime',
    launch,
    getDb: () => db,
    reportDeps: { getDb: () => db, isWaitingForMail: () => false, notify: () => {} },
    messageWaiters: { onWaitEnded: () => () => {} },
    getRestartResume: () => ({ settleStartup: () => {}, isResumingThisStart: () => false }),
    getTurnStops: () => ({ backgroundWaits: waits, reportRestingPane: async () => {} }),
    reportUnconfirmedStart: async () => {},
    notifyOffersChanged: () => {}
  }).reportOnce()
}

const escalations = () =>
  db.db
    .prepare("SELECT body FROM messages WHERE to_handle = ? AND type = 'escalation'")
    .all(`run:${runId}`)
    .map((message) => String(message.body))

const SAVED_ROW = {
  state: 'done',
  structuredHost: 'held',
  mainAgent: { outcome: 'success', stateStartedAt: TURN_END }
}

it('reports a lost wait once although its finished turn was restored first', async () => {
  await crashWhileWaiting()
  await rig.host.tabs.seedSessionTabs()
  expect(statusRow()).toMatchObject(SAVED_ROW)

  await reportRestart()
  await reportRestart()
  expect(escalations()).toEqual([expect.stringContaining('exited (process ended)')])
})

it('reports a lost wait whose finished turn is restored while the host answers', async () => {
  await crashWhileWaiting()
  const goneCut = Promise.withResolvers<ReadonlySet<string>>()
  const reported = reportRestart({ goneCut: goneCut.promise })
  await rig.host.tabs.seedSessionTabs()
  expect(statusRow()).toMatchObject(SAVED_ROW)
  goneCut.resolve(new Set())
  await reported
  expect(escalations()).toEqual([expect.stringContaining('exited (process ended)')])
})

it('reports a lost wait once after the crash report opened its chat', async () => {
  await crashWhileWaiting()
  await rig.host.collaboratorsForTests().runtimeState.reconcileLeases(SESSION)
  expect(statusRow()).toBeNull()

  const goneCut = Promise.withResolvers<ReadonlySet<string>>()
  const reported = reportRestart({
    cutByLastRun: new Set([SESSION]),
    goneCut: goneCut.promise
  })
  await eventually(() => expect(statusRow()).toMatchObject(SAVED_ROW))
  goneCut.resolve(new Set())
  await reported
  expect(escalations()).toEqual([expect.stringContaining('exited (process ended)')])
})

it('keeps a restored wait recorded and silent while its agent may still run', async () => {
  ownerProbe = { outcome: 'indeterminate', reason: 'the host did not answer' }
  await crashWhileWaiting()
  await rig.host.tabs.seedSessionTabs()
  expect(statusRow()).toMatchObject(SAVED_ROW)

  await reportRestart()
  vi.spyOn(rig.host.reads, 'agentRunning').mockReturnValue(true)
  await reportRestart()
  expect(escalations()).toEqual([])
  expect(recordedBackgroundWait(db, dispatchId)).not.toBeNull()
})

it('clears a wait when the restored turn is a newer one', async () => {
  await crashWhileWaiting()
  await rig.store.updateRecord(SESSION, {
    kind: 'last-turn',
    lastTurn: { state: 'settled', at: TURN_END + 1, outcome: 'success', prompt: 'next' }
  })
  await rig.host.tabs.seedSessionTabs()

  await reportRestart()
  expect(escalations()).toEqual([])
  expect(recordedBackgroundWait(db, dispatchId)).toBeNull()
})
