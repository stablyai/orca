import { describe, expect, it } from 'vitest'
import { OrchestrationDb } from '../orchestration-db'
import { openRemoteRunLink } from './remote-run-links'
import { getRemotePlacement, markRemotePlacementNeverSent } from './remote-placement-hold'
import { recordRemoteStart, reserveRemotePlacement } from './remote-placements'
import { recordRemoteDispatchState } from './remote-dispatch-records'
import { readParentWorkerReservations } from './parent-worker-reservation-store'

describe('remote placement send_attempt fencing', () => {
  it('prevents an older unsent failure from marking never_sent_at after a concurrent retry starts', () => {
    const db = new OrchestrationDb(':memory:')
    try {
      const run = db.createRun({
        objective: 'o',
        coordinatorHandle: 'term_coord',
        coordinatorPaneKey: null
      })
      const link = openRemoteRunLink(db, run.id, {
        environmentId: 'env-1',
        name: 'worker-box',
        peerFingerprint: 'peer-fp',
        homePeerFingerprint: 'home-fp',
        pairingRevision: 1
      })
      const first = reserveRemotePlacement(db, {
        link,
        taskId: 'task_race',
        requestKey: 'req-1',
        creator: { kind: 'system' },
        create: { spec: 'do work' }
      })
      const second = reserveRemotePlacement(db, {
        link,
        taskId: 'task_race',
        requestKey: 'req-1',
        creator: { kind: 'system' }
      })
      expect(first.nothingSent).toBe(true)
      expect(second.nothingSent).toBe(false)
      expect(second.sendAttempt).toBe(first.sendAttempt + 1)

      // First attempt fails before sending after the second attempt already started: must not mark never_sent_at.
      markRemotePlacementNeverSent(db, 'task_race', 'req-1', first.sendAttempt)
      expect(getRemotePlacement(db, 'task_race')?.never_sent_at).toBeNull()

      // Cancelling the task must still be refused while the second attempt may have reached the server.
      expect(() => db.updateTaskStatus('task_race', 'failed')).toThrow(/active/)
    } finally {
      db.close()
    }
  })
})

it('re-arms a parent hold on resend and keeps settled holds clear through a reset', () => {
  const db = new OrchestrationDb(':memory:')
  try {
    const run = db.createRun({
      objective: 'paired start',
      coordinatorHandle: 'term_coord',
      coordinatorPaneKey: null
    })
    const link = openRemoteRunLink(db, run.id, {
      environmentId: 'env-1',
      name: 'worker-box',
      peerFingerprint: 'peer-fp',
      homePeerFingerprint: 'home-fp',
      pairingRevision: 1
    })
    const key = { taskId: 'task_parent_hold', requestKey: 'req-1' }
    const instanceId = 'parent-instance'
    const first = { instanceId, attemptId: 'first-send' }
    const second = { instanceId, attemptId: 'second-send' }
    const read = () => readParentWorkerReservations(db, instanceId)
    const receipt = (dispatchId: string, parentStart: { attemptId: string }) =>
      recordRemoteStart(db, {
        ...key,
        conversationId: link.conversation_id,
        dispatchId,
        parentStart
      })
    const stop = (dispatchId: string) =>
      recordRemoteDispatchState(db, dispatchId, {
        status: 'failed',
        worker_state: 'stopped',
        last_failure: null,
        agent: null
      })

    reserveRemotePlacement(db, {
      ...key,
      link,
      parentStart: first,
      creator: { kind: 'system' },
      create: { spec: 'do work' }
    })
    receipt('first-dispatch', first)
    stop('first-dispatch')
    expect(read()).toEqual([])

    reserveRemotePlacement(db, { ...key, link, parentStart: second, creator: { kind: 'system' } })
    receipt('first-dispatch', first)
    expect(read()).toMatchObject([{ dispatchId: null }])
    receipt('second-dispatch', second)
    expect(read()).toMatchObject([{ dispatchId: 'second-dispatch' }])

    stop('second-dispatch')
    db.resetAll()
    expect(read()).toEqual([])
  } finally {
    db.close()
  }
})
