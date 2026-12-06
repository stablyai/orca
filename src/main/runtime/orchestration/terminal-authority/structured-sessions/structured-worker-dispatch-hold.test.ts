import { afterEach, describe, expect, it } from 'vitest'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { codexProviderHandle } from '../../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import type { AgentSessionRecord } from '../../../../../shared/agent-session/lifecycle/agent-session-record'
import { HOST_TEST_LOCATION } from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { OrchestrationDb } from '../../db/orchestration-db'
import { structuredWorkerOpenDispatchHold } from './structured-worker-dispatch-hold'
import { structuredWorkerOwesWork } from './structured-worker-custody'
import {
  mintStructuredWorkerHandle,
  mintStructuredWorkerPaneKey,
  structuredWorkerProcessIncarnation
} from './structured-worker-identity'

const SESSION = testOrcaSessionId('8c1f2d3e-4a5b-4c6d-8e7f-9a0b1c2d3e4f')

type Record = Pick<
  AgentSessionRecord,
  'sessionId' | 'location' | 'provider' | 'providerHandleChain'
>

const RECORD: Record = {
  sessionId: SESSION,
  location: HOST_TEST_LOCATION,
  provider: 'codex',
  providerHandleChain: [
    {
      linkId: 'link-1',
      handle: codexProviderHandle('thread-1'),
      origin: 'created',
      mintedAtFence: 1,
      observedAt: 1
    }
  ]
}

let db: OrchestrationDb | undefined
afterEach(() => {
  db?.close()
  db = undefined
})

/** A structured worker in the session, with one open Dispatch whose worker row is ready. */
function workerWithOpenDispatch() {
  const database = new OrchestrationDb(':memory:')
  db = database
  const run = database.createRun({
    objective: 'Ship the release',
    coordinatorHandle: 'term_coordinator',
    coordinatorPaneKey: 'tab_coordinator:11111111-1111-4111-8111-111111111111'
  })
  const task = database.createTask({ spec: 'Tidy the notes', runId: run.id })
  const { dispatch } = database.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    maxDepth: 10,
    taskId: task.id,
    startOptions: {}
  })
  database.prepareStartingWorkerAuthority({
    dispatchId: dispatch.id,
    handle: mintStructuredWorkerHandle(),
    paneKey: mintStructuredWorkerPaneKey(SESSION),
    processIncarnation: structuredWorkerProcessIncarnation(SESSION),
    hostScope: JSON.stringify({ kind: 'local', hostId: 'local' }),
    worktreeId: HOST_TEST_LOCATION.workspaceId,
    terminalOwnership: 'created',
    effects: [],
    setupState: 'not_applicable'
  })
  database.markWorkerDispatchReady(dispatch.id)
  return { database, dispatchId: dispatch.id, taskId: task.id }
}

describe('how an open Dispatch holds a structured worker against the idle sweep', () => {
  it('is lapsable for a settled local Dispatch on a resumable Claude or Codex worker', () => {
    const { database } = workerWithOpenDispatch()
    expect(structuredWorkerOwesWork(database, RECORD)).toBe(true)
    expect(structuredWorkerOpenDispatchHold(database, RECORD)).toBe('lapsable')
    expect(structuredWorkerOpenDispatchHold(database, { ...RECORD, provider: 'claude' })).toBe(
      'lapsable'
    )
  })

  it('is none without a database, an owned worker or an open Dispatch', () => {
    expect(structuredWorkerOpenDispatchHold(null, RECORD)).toBe('none')
    const { database, dispatchId } = workerWithOpenDispatch()
    expect(
      structuredWorkerOpenDispatchHold(database, {
        ...RECORD,
        sessionId: testOrcaSessionId('00000000-0000-4000-8000-000000000001')
      })
    ).toBe('none')
    database.db
      .prepare(`UPDATE dispatch_contexts SET status = 'completed' WHERE id = ?`)
      .run(dispatchId)
    expect(structuredWorkerOwesWork(database, RECORD)).toBe(false)
    expect(structuredWorkerOpenDispatchHold(database, RECORD)).toBe('none')
  })

  it.each(['starting', 'start_unknown', 'stopping', 'stop_unknown'])(
    'holds while the worker row is %s',
    (state) => {
      const { database, dispatchId } = workerWithOpenDispatch()
      database.db
        .prepare(`UPDATE worker_dispatches SET state = ? WHERE dispatch_id = ?`)
        .run(state, dispatchId)
      expect(structuredWorkerOpenDispatchHold(database, RECORD)).toBe('holds')
    }
  )

  it('holds for a provider a message cannot resume, or with no recorded provider handle', () => {
    const { database } = workerWithOpenDispatch()
    for (const provider of ['acp', 'pi', 'omp'] as const) {
      expect(structuredWorkerOpenDispatchHold(database, { ...RECORD, provider })).toBe('holds')
    }
    expect(structuredWorkerOpenDispatchHold(database, { ...RECORD, providerHandleChain: [] })).toBe(
      'holds'
    )
  })

  it('holds for a Dispatch with a remote attachment or a federation row', () => {
    const remote = workerWithOpenDispatch()
    remote.database.db
      .prepare(
        `INSERT INTO remote_dispatch_attachments (dispatch_id, task_id, home_peer_fingerprint, runtime_epoch)
         VALUES (?, ?, 'peer', 'epoch')`
      )
      .run(remote.dispatchId, remote.taskId)
    expect(structuredWorkerOpenDispatchHold(remote.database, RECORD)).toBe('holds')
    remote.database.close()
    const federated = workerWithOpenDispatch()
    federated.database.db
      .prepare(
        `INSERT INTO federated_dispatches (dispatch_id, environment_id, environment_name, peer_fingerprint)
         VALUES (?, 'env', 'Server', 'peer')`
      )
      .run(federated.dispatchId)
    expect(structuredWorkerOpenDispatchHold(federated.database, RECORD)).toBe('holds')
  })
})
