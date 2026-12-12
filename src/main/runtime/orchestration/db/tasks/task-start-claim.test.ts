import { afterEach, describe, expect, it } from 'vitest'
import { OrchestrationDb } from '../orchestration-db'
import '../contract-constants'
import '../messages/mailbox-routing-page'
import '../dispatch-row-writer'
import '../attempt-outcome-projection'
import type { OrchestrationWorkerServer } from '../../federation/environment-transport'
import { OrchestrationError } from '../../orchestration-error'
import {
  ABANDONED_HERE,
  isRemoteAttemptSettledForRetry
} from '../remote-owned/remote-dispatch-records'
import { recordRemoteStart, reserveRemotePlacement } from '../remote-owned/remote-placements'
import { openRemoteRunLink } from '../remote-owned/remote-run-links'
import { claimTaskForStart } from './task-start-claim'

const SERVER: OrchestrationWorkerServer = {
  environmentId: 'env_server',
  name: 'Server',
  peerFingerprint: 'fp_server',
  homePeerFingerprint: 'fp_home',
  pairingRevision: 1
}

const dbs: OrchestrationDb[] = []

function createDb(): OrchestrationDb {
  const db = new OrchestrationDb(':memory:')
  dbs.push(db)
  return db
}

afterEach(() => {
  for (const db of dbs.splice(0)) {
    db.close()
  }
})

describe('isRemoteAttemptSettledForRetry', () => {
  it('refuses circuit_broken remote dispatches even when worker_state is failed or abandoned here', () => {
    expect(
      isRemoteAttemptSettledForRetry({
        status: 'circuit_broken',
        worker_state: 'failed',
        task_settled_here: 0
      })
    ).toBe(false)
    expect(
      isRemoteAttemptSettledForRetry({
        status: 'circuit_broken',
        worker_state: 'failed',
        task_settled_here: ABANDONED_HERE
      })
    ).toBe(false)
    expect(
      isRemoteAttemptSettledForRetry({
        status: 'circuit_broken',
        worker_state: null,
        task_settled_here: 0
      })
    ).toBe(false)
  })

  it('allows ordinary failed remote dispatches to be retried', () => {
    expect(
      isRemoteAttemptSettledForRetry({
        status: 'failed',
        worker_state: 'failed',
        task_settled_here: 0
      })
    ).toBe(true)
    expect(
      isRemoteAttemptSettledForRetry({
        status: 'failed',
        worker_state: null,
        task_settled_here: 0
      })
    ).toBe(true)
  })
})

describe('claimTaskForStart (remote circuit_broken retry fencing)', () => {
  function setupRemoteAttempt(status: 'failed' | 'circuit_broken', lastFailure: string) {
    const db = createDb()
    const run = db.createRun({
      objective: 'test',
      coordinatorHandle: 'term_coord',
      coordinatorPaneKey: null
    })
    const link = openRemoteRunLink(db, run.id, SERVER)
    const taskId = 'task_remote_cb_01'
    reserveRemotePlacement(db, {
      link,
      taskId,
      requestKey: 'start-key-1',
      create: { spec: 'work' },
      creator: { kind: 'terminal', handle: 'term_coord' }
    })
    recordRemoteStart(db, {
      conversationId: link.conversation_id,
      taskId,
      dispatchId: 'ctx_remote_1',
      requestKey: 'start-key-1'
    })
    db.db
      .prepare(
        `UPDATE remote_dispatches
         SET status = ?, worker_state = 'failed', last_failure = ?
         WHERE dispatch_id = ?`
      )
      .run(status, lastFailure, 'ctx_remote_1')
    db.db.prepare("UPDATE tasks SET status = 'failed' WHERE id = ?").run(taskId)
    const task = db.getTask(taskId)!
    return { db, task }
  }

  it('refuses a local retry when the paired server already circuit-broke the dispatch', () => {
    const { db, task } = setupRemoteAttempt('circuit_broken', 'Repeated build error')
    let caught: unknown
    try {
      claimTaskForStart(db, task, { retryOf: 'ctx_remote_1' })
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(OrchestrationError)
    const orchestrationError = caught as OrchestrationError
    expect(orchestrationError.code).toBe('task_not_startable')
    expect(orchestrationError.message).toContain('will not retry it again')
    expect(orchestrationError.message).toContain('Repeated build error')
    const data =
      typeof orchestrationError.data === 'object' &&
      orchestrationError.data !== null &&
      'nextSteps' in orchestrationError.data &&
      Array.isArray(orchestrationError.data.nextSteps)
        ? orchestrationError.data.nextSteps
        : []
    const nextSteps = data.filter((step): step is string => typeof step === 'string')
    expect(nextSteps[0]).toContain('Do not retry this Task')
    expect(nextSteps[0]).toContain('Report the failure to the user')
    expect(nextSteps.join(' ')).not.toContain('--retry-of must name the latest settled Dispatch')
  })

  it('still allows a local retry after an ordinary failed remote dispatch', () => {
    const { db, task } = setupRemoteAttempt('failed', 'Transient error')
    expect(claimTaskForStart(db, task, { retryOf: 'ctx_remote_1' })).toEqual({ priorFailures: 0 })
  })
})
