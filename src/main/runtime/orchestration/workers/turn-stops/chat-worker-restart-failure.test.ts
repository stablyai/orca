import { afterEach, expect, it } from 'vitest'
import {
  agentSessionFailureFact,
  type AgentSessionFailureKind
} from '../../../../../shared/agent-session/failures/agent-session-failure'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { BACKGROUND_WAKE_SENDER } from '../../../../../shared/orchestration/mailbox/background-wake-sender'
import type { StructuredAgentSessionRequestFailure } from '../../../../native-chat/agent-session-wire/observations/structured-agent-session-request-failures'
import { OrchestrationDb } from '../../db/orchestration-db'
import { readWorkerPresence } from '../../db/worker-presence/worker-presence-store'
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
  const run = database.createRun({
    objective: 'collect a report',
    coordinatorHandle: 'term_coordinator',
    coordinatorPaneKey: 'tab_coordinator:11111111-1111-4111-8111-111111111111'
  })
  const task = database.createTask({ spec: 'inspect a file', runId: run.id })
  const { dispatch } = database.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    maxDepth: 10,
    taskId: task.id,
    startOptions: {},
    runtimeEpoch: startedBy
  })
  database.prepareStartingWorkerAuthority({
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
  database.markWorkerDispatchReady(dispatch.id)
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

function coordinatorAlertKinds(database: OrchestrationDb, runId: string): unknown[] {
  return database
    .getUnreadRunMailbox(runId, 20, ['escalation'])
    .map(({ payload }) => JSON.parse(payload ?? 'null')?.failureKind)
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

  expect(database.getDispatchContextById(dispatchId)?.status).toBe('failed')
  expect(mailCount(database)).toBe(1)
  const retry = database.createStartingWorkerDispatch({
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

  expect(database.getDispatchContextById(dispatchId)?.status).toBe('dispatched')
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

  expect(database.getDispatchContextById(dispatchId)?.status).toBe('dispatched')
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

  expect(database.getDispatchContextById(dispatchId)?.status).toBe('dispatched')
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

  expect(database.getDispatchContextById(dispatchId)?.status).toBe('dispatched')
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

  expect(database.getDispatchContextById(dispatchId)?.status).toBe('dispatched')
})

it('alerts once on repeated start failures of the same kind while no new mail reached the worker', async () => {
  const { database, runId, dispatchId } = readyWorker(THIS_ORCA)

  for (const id of ['req-1', 'req-2', 'req-3']) {
    await escalateChatWorkerError(failedRequest(id, 'providerStartFailed'), deps(database))
  }

  expect(coordinatorAlertKinds(database, runId)).toEqual(['providerStartFailed'])
  expect(database.getDispatchContextById(dispatchId)?.status).toBe('dispatched')
  expect(readWorkerPresence(database, dispatchId)).toMatchObject({
    presence: 'resting',
    fence: `request:${SESSION}:turn:req-3`,
    report: null
  })
})

it('re-arms one start-failure alert after new mail to the worker, and ignores background wakes', async () => {
  const { database, runId, dispatchId } = readyWorker(THIS_ORCA)

  await escalateChatWorkerError(failedRequest('req-1', 'startFailed'), deps(database))
  await escalateChatWorkerError(failedRequest('req-2', 'startFailed'), deps(database))
  expect(coordinatorAlertKinds(database, runId)).toEqual(['startFailed'])

  database.insertMessage({
    from: BACKGROUND_WAKE_SENDER,
    to: `dispatch:${dispatchId}`,
    subject: 'Background task finished',
    body: 'wake',
    type: 'status',
    runId
  })
  await escalateChatWorkerError(failedRequest('req-3', 'startFailed'), deps(database))
  expect(coordinatorAlertKinds(database, runId)).toEqual(['startFailed'])

  database.insertMessage({
    from: 'term_coordinator',
    to: `dispatch:${dispatchId}`,
    subject: 'Continue',
    body: 'Try again.',
    type: 'status',
    runId
  })
  await escalateChatWorkerError(failedRequest('req-4', 'startFailed'), deps(database))
  await escalateChatWorkerError(failedRequest('req-5', 'startFailed'), deps(database))
  expect(coordinatorAlertKinds(database, runId)).toEqual(['startFailed', 'startFailed'])
})

it('still alerts when a different failure kind follows a repeated start failure', async () => {
  const { database, runId } = readyWorker(THIS_ORCA)

  await escalateChatWorkerError(failedRequest('req-1', 'restartFailed'), deps(database))
  await escalateChatWorkerError(failedRequest('req-2', 'restartFailed'), deps(database))
  await escalateChatWorkerError(failedRequest('req-3', 'providerStartFailed'), deps(database))
  await escalateChatWorkerError(failedRequest('req-4', 'providerStartFailed'), deps(database))
  await escalateChatWorkerError(failedRequest('req-5', 'usageLimitReached'), deps(database))
  await escalateChatWorkerError(failedRequest('req-6', 'usageLimitReached'), deps(database))

  expect(coordinatorAlertKinds(database, runId)).toEqual([
    'restartFailed',
    'providerStartFailed',
    'usageLimitReached',
    'usageLimitReached'
  ])
})
