import { afterEach, expect, it } from 'vitest'
import {
  agentSessionFailureFact,
  type AgentSessionFailureKind
} from '../../../../../shared/agent-session/failures/agent-session-failure'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import type { StructuredAgentSessionRequestFailure } from '../../../../native-chat/agent-session-wire/observations/structured-agent-session-request-failures'
import { OrchestrationDb } from '../../db/orchestration-db'
import {
  mintStructuredWorkerHandle,
  mintStructuredWorkerPaneKey,
  structuredWorkerIdentities,
  structuredWorkerProcessIncarnation
} from '../../terminal-authority/structured-sessions/structured-worker-identity'
import { escalateChatWorkerError } from './chat-worker-error-escalation'

const SESSION = testOrcaSessionId('4d2a8c61-9b3e-4f17-a5c0-7e1f3b9d2a46')
const HANDLE = mintStructuredWorkerHandle()
let db: OrchestrationDb | undefined

afterEach(() => {
  structuredWorkerIdentities.forget(HANDLE)
  db?.close()
  db = undefined
})

const EARLIER_ORCA = 'runtime-before-restart'
const THIS_ORCA = 'runtime-under-test'

function readyWorker(startedBy = EARLIER_ORCA) {
  const database = new OrchestrationDb(':memory:')
  db = database
  const run = database.runs.createRun({
    objective: 'collect a report',
    coordinatorHandle: 'term_coordinator',
    coordinatorPaneKey: 'tab_coordinator:11111111-1111-4111-8111-111111111111'
  })
  const task = database.tasks.createTask({ spec: 'inspect a file', runId: run.id })
  const { dispatch } = database.workerStarts.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    maxDepth: 10,
    taskId: task.id,
    startOptions: {},
    runtimeEpoch: startedBy
  })
  database.workerAuthority.prepareStartingWorkerAuthority({
    dispatchId: dispatch.id,
    handle: HANDLE,
    paneKey: mintStructuredWorkerPaneKey(SESSION),
    processIncarnation: structuredWorkerProcessIncarnation(SESSION),
    hostScope: JSON.stringify({ kind: 'local', hostId: 'local' }),
    worktreeId: 'wt-1',
    terminalOwnership: 'created',
    effects: [],
    setupState: 'not_applicable'
  })
  database.workerDispatches.markWorkerDispatchReady(dispatch.id)
  return { database, runId: run.id, taskId: task.id, dispatchId: dispatch.id }
}

// Each delivery retry fails the same start or restart under a new request id.
function failedRequest(
  id: string,
  kind: AgentSessionFailureKind = 'restartFailed'
): StructuredAgentSessionRequestFailure {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the escalation reads only the failure fact of `death`, not the ended child's identity.
  return {
    sessionId: SESSION,
    agent: 'antigravity',
    kind: 'turn',
    id,
    outcome: 'interruption',
    death: { failure: agentSessionFailureFact(kind, { neverReachedAgent: true }) },
    read: async () => undefined
  } as unknown as StructuredAgentSessionRequestFailure
}

function restartFailed(id: string): StructuredAgentSessionRequestFailure {
  return failedRequest(id, 'restartFailed')
}

function mailCount(database: OrchestrationDb): number {
  const row = database.db.prepare('SELECT COUNT(*) AS n FROM messages').get()
  return typeof row?.n === 'number' ? row.n : -1
}

const deps = (database: OrchestrationDb) => ({
  getDb: () => database,
  notify: () => {},
  isWaitingForMail: () => false
})

it('fails a proven-exited worker once on repeated restart failures, so its Task can be retried at once', async () => {
  const { database, taskId, dispatchId } = readyWorker()
  const restart = {
    runtimeId: THIS_ORCA,
    settledRun: () => 1,
    idleNow: () => true,
    runLiveness: async () => 'exited' as const
  }

  for (const id of ['req-1', 'req-2', 'req-3']) {
    await escalateChatWorkerError(restartFailed(id), deps(database), restart)
  }

  expect(database.dispatches.getDispatchContextById(dispatchId)?.status).toBe('failed')
  expect(mailCount(database)).toBe(1)
  const retry = database.workerStarts.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    maxDepth: 10,
    taskId,
    startOptions: {},
    retryOf: dispatchId
  })
  expect(retry.dispatch.id).not.toBe(dispatchId)
})

it('never settles a worker whose agent may still be running', async () => {
  const { database, dispatchId } = readyWorker()
  const restart = {
    runtimeId: THIS_ORCA,
    settledRun: () => 1,
    idleNow: () => true,
    runLiveness: async () => 'unverifiable' as const
  }

  await escalateChatWorkerError(restartFailed('req-1'), deps(database), restart)

  expect(database.dispatches.getDispatchContextById(dispatchId)?.status).toBe('dispatched')
  expect(mailCount(database)).toBe(1)
})

it('leaves a worker this Orca started to its coordinator, since its restart can be retried', async () => {
  const { database, dispatchId } = readyWorker(THIS_ORCA)
  const restart = {
    runtimeId: THIS_ORCA,
    settledRun: () => 1,
    idleNow: () => true,
    runLiveness: async () => 'exited' as const
  }

  await escalateChatWorkerError(restartFailed('req-1'), deps(database), restart)

  expect(database.dispatches.getDispatchContextById(dispatchId)?.status).toBe('dispatched')
})

it('never settles on a refusal that came while the lease was unreconciled', async () => {
  const { database, dispatchId } = readyWorker()
  const restart = {
    runtimeId: THIS_ORCA,
    settledRun: () => null,
    idleNow: () => true,
    runLiveness: async () => 'exited' as const
  }

  await escalateChatWorkerError(restartFailed('req-1'), deps(database), restart)

  expect(database.dispatches.getDispatchContextById(dispatchId)?.status).toBe('dispatched')
})

it('keeps the Dispatch of a worker whose agent started again while its exit was read', async () => {
  const { database, dispatchId } = readyWorker()
  const restart = {
    runtimeId: THIS_ORCA,
    settledRun: () => 1,
    idleNow: () => false,
    runLiveness: async () => 'exited' as const
  }

  await escalateChatWorkerError(restartFailed('req-1'), deps(database), restart)

  expect(database.dispatches.getDispatchContextById(dispatchId)?.status).toBe('dispatched')
})

it('keeps the Dispatch when a newer run began while the failed one was proven exited', async () => {
  const { database, dispatchId } = readyWorker()
  let run = 1
  const restart = {
    runtimeId: THIS_ORCA,
    settledRun: () => run,
    idleNow: () => true,
    runLiveness: async () => {
      run = 2
      return 'exited' as const
    }
  }

  await escalateChatWorkerError(restartFailed('req-1'), deps(database), restart)

  expect(database.dispatches.getDispatchContextById(dispatchId)?.status).toBe('dispatched')
})
