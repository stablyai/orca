import { afterEach, describe, expect, it } from 'vitest'
import { OrchestrationDb } from '../orchestration-db'
import '../contract-constants'
import '../messages/mailbox-routing-page'
import '../dispatch-row-writer'
import '../attempt-outcome-projection'
import { observeTerminalWorkerExit } from '../../workers/lifecycle/worker-exit-observation'
import type { OrchestrationCoordinatorKey } from '../../addressing/orchestration-caller-identity'
import { recordWorkerResumeSession } from './worker-follow-up-lineage'

const COORDINATOR_PANE = 'tab_coord:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const WORKER_PANE = 'tab_worker:bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const WORKER_INCARNATION = 'pty-worker:11111111-1111-4111-8111-111111111111'
const SUPERVISOR: OrchestrationCoordinatorKey = {
  terminalHandle: 'term_coord',
  paneKey: COORDINATOR_PANE,
  orcaSessionId: null
}
const OTHER_CALLER: OrchestrationCoordinatorKey = {
  terminalHandle: 'term_other',
  paneKey: 'tab_other:cccccccc-cccc-4ccc-8ccc-cccccccccccc',
  orcaSessionId: null
}

const dbs: OrchestrationDb[] = []
afterEach(() => {
  dbs.splice(0).forEach((db) => db.close())
})

function createExternalWorker(spec = 'review the diff', hostScope?: string) {
  const db = new OrchestrationDb(':memory:')
  dbs.push(db)
  const run = db.createRun({
    objective: 'review',
    coordinatorHandle: 'term_coord',
    coordinatorPaneKey: COORDINATOR_PANE
  })
  const task = db.createTask({ spec, runId: run.id })
  const { dispatch } = db.createStartingWorkerDispatch({
    creator: { kind: 'terminal', handle: 'term_coord', paneKey: COORDINATOR_PANE },
    maxDepth: Number.MAX_SAFE_INTEGER,
    taskId: task.id,
    startOptions: { agent: 'codex' }
  })
  db.prepareStartingWorkerAuthority({
    dispatchId: dispatch.id,
    handle: 'term_worker',
    paneKey: WORKER_PANE,
    processIncarnation: WORKER_INCARNATION,
    worktreeId: 'repo::worktree',
    setupState: 'not_applicable',
    effects: [],
    terminalOwnership: 'external',
    hostScope
  })
  db.markWorkerDispatchReady(dispatch.id)
  return { db, run, task, dispatch }
}

function closeExternalTerminal(db: OrchestrationDb): boolean {
  return observeTerminalWorkerExit(
    db,
    'runtime-1',
    {
      handle: 'term_worker',
      paneKey: WORKER_PANE,
      processIncarnation: WORKER_INCARNATION,
      error: 'Terminal closed by operator request',
      options: { workerProcessExited: true, terminationReason: 'operator_close' },
      processExited: true,
      processDeathCertified: true,
      gone: { reason: 'lost', cause: 'it was closed in Orca', lastOutput: undefined }
    },
    { getDb: () => db, isWaitingForMail: () => false, notify: () => {} }
  )
}

describe('supervising coordinator settlement', () => {
  it('lets only the supervising coordinator settle once, then releases the external terminal on close', () => {
    const { db, task, dispatch } = createExternalWorker()

    expect(() =>
      db.settleWorkerDispatchAsSupervisor({
        dispatchId: dispatch.id,
        outcome: 'succeeded',
        result: 'review passed',
        supervisor: OTHER_CALLER
      })
    ).toThrowError(expect.objectContaining({ code: 'consumer_fenced' }))
    expect(db.getDispatchContextById(dispatch.id)?.status).toBe('dispatched')
    expect(db.getTask(task.id)?.status).toBe('dispatched')
    expect(db.getWorkerDispatch(dispatch.id)?.state).toBe('ready')

    expect(
      db.settleWorkerDispatchAsSupervisor({
        dispatchId: dispatch.id,
        outcome: 'succeeded',
        result: 'review passed',
        supervisor: SUPERVISOR
      })
    ).toMatchObject({
      dispatchId: dispatch.id,
      taskId: task.id,
      outcome: 'succeeded',
      alreadySettled: false
    })
    expect(db.getDispatchContextById(dispatch.id)).toMatchObject({ status: 'completed' })
    expect(db.getTask(task.id)).toMatchObject({ status: 'completed', result: 'review passed' })
    expect(db.getWorkerDispatch(dispatch.id)).toMatchObject({
      state: 'succeeded',
      stage: 'settled'
    })

    expect(
      db.settleWorkerDispatchAsSupervisor({
        dispatchId: dispatch.id,
        outcome: 'succeeded',
        result: 'review passed',
        supervisor: SUPERVISOR
      })
    ).toMatchObject({ alreadySettled: true })
    expect(db.getWorkerTerminalResourceByOwner(dispatch.id)).toMatchObject({
      ownership_state: 'external',
      release_state: 'not_requested'
    })

    expect(closeExternalTerminal(db)).toBe(false)
    expect(db.getDispatchContextById(dispatch.id)?.status).toBe('completed')
    expect(db.getWorkerDispatch(dispatch.id)).toMatchObject({
      state: 'succeeded',
      stage: 'settled'
    })
    expect(db.getWorkerTerminalResourceByOwner(dispatch.id)).toMatchObject({
      ownership_state: 'released',
      release_state: 'released'
    })
  })

  it('settles a failed verdict as failed and refuses a conflicting later verdict', () => {
    const { db, task, dispatch } = createExternalWorker()
    expect(
      db.settleWorkerDispatchAsSupervisor({
        dispatchId: dispatch.id,
        outcome: 'failed',
        result: 'review found a blocker',
        supervisor: SUPERVISOR
      })
    ).toMatchObject({ outcome: 'failed', alreadySettled: false })
    expect(db.getDispatchContextById(dispatch.id)).toMatchObject({ status: 'failed' })
    expect(db.getTask(task.id)).toMatchObject({
      status: 'failed',
      result: 'review found a blocker'
    })
    expect(db.getWorkerDispatch(dispatch.id)).toMatchObject({ state: 'failed', stage: 'settled' })
    expect(() =>
      db.settleWorkerDispatchAsSupervisor({
        dispatchId: dispatch.id,
        outcome: 'succeeded',
        result: 'changed mind',
        supervisor: SUPERVISOR
      })
    ).toThrowError(expect.objectContaining({ code: 'dispatch_inactive' }))
  })

  it('still fails a terminal close with no recorded verdict, including repeat exit observations', () => {
    const { db, task, dispatch } = createExternalWorker()
    expect(closeExternalTerminal(db)).toBe(true)
    expect(db.getDispatchContextById(dispatch.id)).toMatchObject({
      status: 'failed',
      last_failure: 'Terminal closed by operator request',
      termination_reason: 'operator_close'
    })
    expect(db.getWorkerDispatch(dispatch.id)).toMatchObject({
      state: 'failed',
      stage: 'process_exited',
      last_error: 'Terminal closed by operator request'
    })
    expect(db.getTask(task.id)?.status).toBe('ready')
    expect(db.getWorkerTerminalResourceByOwner(dispatch.id)).toMatchObject({
      ownership_state: 'external',
      release_state: 'not_requested'
    })
    expect(closeExternalTerminal(db)).toBe(false)
    expect(db.getDispatchContextById(dispatch.id)?.status).toBe('failed')
    expect(db.getWorkerDispatch(dispatch.id)).toMatchObject({
      state: 'failed',
      stage: 'process_exited',
      last_error: 'Terminal closed by operator request'
    })
    expect(db.getWorkerTerminalResourceByOwner(dispatch.id)).toMatchObject({
      ownership_state: 'external',
      release_state: 'not_requested'
    })
  })

  it('arms the two-minute owned-terminal grace on a shared report commit', () => {
    const db = new OrchestrationDb(':memory:')
    dbs.push(db)
    const run = db.createRun({
      objective: 'owned',
      coordinatorHandle: 'term_coord',
      coordinatorPaneKey: COORDINATOR_PANE
    })
    const task = db.createTask({ spec: 'owned terminal review', runId: run.id })
    const { dispatch } = db.createStartingWorkerDispatch({
      creator: { kind: 'terminal', handle: 'term_coord', paneKey: COORDINATOR_PANE },
      maxDepth: Number.MAX_SAFE_INTEGER,
      taskId: task.id,
      startOptions: { agent: 'codex' }
    })
    db.prepareStartingWorkerAuthority({
      dispatchId: dispatch.id,
      handle: 'term_worker',
      paneKey: WORKER_PANE,
      processIncarnation: WORKER_INCARNATION,
      worktreeId: 'repo::worktree',
      setupState: 'not_applicable',
      effects: [],
      terminalOwnership: 'created'
    })
    db.markWorkerDispatchReady(dispatch.id)
    expect(
      db.settleWorkerDispatchAsSupervisor({
        dispatchId: dispatch.id,
        outcome: 'succeeded',
        result: 'owned review passed',
        supervisor: SUPERVISOR
      })
    ).toMatchObject({ alreadySettled: false })
    expect(db.getLiveWorkerTerminalAutoReleaseAt(dispatch.id)).toEqual(expect.any(String))
  })

  it('refuses legacy federated attachments without settling only the home projection', () => {
    const db = new OrchestrationDb(':memory:')
    dbs.push(db)
    const run = db.createRun({
      objective: 'federated review',
      coordinatorHandle: 'term_coord',
      coordinatorPaneKey: COORDINATOR_PANE
    })
    const task = db.createTask({ spec: 'remote review', runId: run.id })
    const { dispatch } = db.createStartingWorkerDispatch({
      creator: { kind: 'terminal', handle: 'term_coord', paneKey: COORDINATOR_PANE },
      maxDepth: Number.MAX_SAFE_INTEGER,
      taskId: task.id,
      startOptions: { agent: 'codex' },
      federation: {
        environmentId: 'env_remote',
        environmentName: 'remote server',
        peerFingerprint: 'fp_remote',
        protocolVersion: 3
      }
    })
    db.reconcileFederatedWorkerStart({
      dispatchId: dispatch.id,
      state: 'ready',
      stage: 'remote_input_accepted',
      worktreeId: 'repo::remote',
      terminalHandle: 'term_remote'
    })
    expect(db.getFederatedDispatch(dispatch.id)?.environment_name).toBe('remote server')
    expect(() =>
      db.settleWorkerDispatchAsSupervisor({
        dispatchId: dispatch.id,
        outcome: 'succeeded',
        result: 'remote review passed',
        supervisor: SUPERVISOR
      })
    ).toThrowError(expect.objectContaining({ code: 'unsupported_remote_dispatch' }))
    expect(db.getDispatchContextById(dispatch.id)?.status).toBe('dispatched')
    expect(db.getTask(task.id)?.status).toBe('dispatched')
    expect(db.getWorkerDispatch(dispatch.id)?.state).toBe('ready')
    expect(
      db.listFederationRelay({ dispatchId: dispatch.id, direction: 'to_home', afterSequence: 0 })
    ).toEqual([])
  })

  it('records the saved provider session as the output reference when the external terminal ends', () => {
    const { db, dispatch } = createExternalWorker(
      'review the diff',
      JSON.stringify({ kind: 'local', hostId: 'local' })
    )
    expect(
      db.settleWorkerDispatchAsSupervisor({
        dispatchId: dispatch.id,
        outcome: 'succeeded',
        result: 'review passed',
        supervisor: SUPERVISOR
      })
    ).toMatchObject({ alreadySettled: false })
    const resource = db.getWorkerTerminalResourceByOwner(dispatch.id)!
    recordWorkerResumeSession(db, resource.id, {
      paneKey: WORKER_PANE,
      processIncarnation: WORKER_INCARNATION,
      connectionId: null,
      agent: 'claude',
      providerSession: { key: 'session_id', id: 'worker-session-1' },
      observedAt: 1_700_000_000_000
    })
    expect(db.getWorkerTerminalArchive(dispatch.id)).toBeUndefined()

    expect(closeExternalTerminal(db)).toBe(false)

    const archive = db.getWorkerTerminalArchive(dispatch.id)
    expect(archive?.kind).toBe('transcript_pin')
    expect(archive?.content).toContain('worker-session-1')
    expect(db.getWorkerTerminalResourceByOwner(dispatch.id)).toMatchObject({
      ownership_state: 'released',
      release_state: 'released',
      archive_source: 'transcript',
      archive_status: 'captured'
    })
  })

  it('refuses to settle a worker that already resumed under a new assignment', () => {
    const { db, task, dispatch } = createExternalWorker()
    db.db
      .prepare("UPDATE worker_dispatches SET stage = 'restart_resumed' WHERE dispatch_id = ?")
      .run(dispatch.id)
    expect(() =>
      db.settleWorkerDispatchAsSupervisor({
        dispatchId: dispatch.id,
        outcome: 'succeeded',
        result: 'review passed',
        supervisor: SUPERVISOR
      })
    ).toThrowError(
      expect.objectContaining({
        code: 'dispatch_inactive',
        data: expect.objectContaining({ effectsApplied: false })
      })
    )
    expect(db.getDispatchContextById(dispatch.id)?.status).toBe('dispatched')
    expect(db.getTask(task.id)?.status).toBe('dispatched')
  })

  it('binds first settlement to the assignment seen at authorization', () => {
    const { db, task, dispatch } = createExternalWorker()
    const seen = db.getDispatchContextById(dispatch.id)!
    expect(() =>
      db.settleWorkerDispatchAsSupervisor({
        dispatchId: dispatch.id,
        outcome: 'succeeded',
        result: 'review passed',
        supervisor: SUPERVISOR,
        expectedConsumerGeneration: seen.consumer_generation + 1,
        expectedProcessIncarnation: seen.process_incarnation
      })
    ).toThrowError(
      expect.objectContaining({
        code: 'consumer_fenced',
        data: expect.objectContaining({ effectsApplied: false })
      })
    )
    expect(db.getDispatchContextById(dispatch.id)?.status).toBe('dispatched')
    expect(db.getTask(task.id)?.status).toBe('dispatched')
    expect(
      db.settleWorkerDispatchAsSupervisor({
        dispatchId: dispatch.id,
        outcome: 'succeeded',
        result: 'review passed',
        supervisor: SUPERVISOR,
        expectedConsumerGeneration: seen.consumer_generation,
        expectedProcessIncarnation: seen.process_incarnation
      })
    ).toMatchObject({ alreadySettled: false })
  })
})
