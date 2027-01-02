import { describe, expect, it } from 'vitest'
import { OrchestrationDb } from '../orchestration-db'
import { openRemoteRunLink } from './remote-run-links'
import { getRemotePlacement, markRemotePlacementNeverSent } from './remote-placement-hold'
import { recordRemoteStart, reserveRemotePlacement } from './remote-placements'

describe('remote placement send_attempt fencing', () => {
  it('prevents an older unsent failure from marking never_sent_at after a concurrent retry starts', () => {
    const db = new OrchestrationDb(':memory:')
    try {
      const run = db.runs.createRun({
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
      expect(() => db.taskStatus.updateTaskStatus('task_race', 'failed')).toThrow(/active/)
    } finally {
      db.close()
    }
  })

  it('refreshes the reservation time for a new request key and keeps it for a same-key resend', () => {
    const db = new OrchestrationDb(':memory:')
    try {
      const run = db.runs.createRun({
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
      reserveRemotePlacement(db, {
        link,
        taskId: 'task_retry',
        requestKey: 'req-1',
        creator: { kind: 'system' },
        create: { spec: 'do work' }
      })
      recordRemoteStart(db, {
        conversationId: link.conversation_id,
        taskId: 'task_retry',
        dispatchId: 'ctx_failed',
        requestKey: 'req-1',
        failure: 'boom'
      })
      db.db
        .prepare(`UPDATE remote_placements SET created_at = '2020-01-01 00:00:00' WHERE task_id = ?`)
        .run('task_retry')

      const retried = reserveRemotePlacement(db, {
        link,
        taskId: 'task_retry',
        requestKey: 'req-2',
        retryOf: 'ctx_failed',
        creator: { kind: 'system' }
      })
      expect(retried.placement.created_at).not.toBe('2020-01-01 00:00:00')
      expect(getRemotePlacement(db, 'task_retry')?.created_at).toBe(retried.placement.created_at)

      db.db
        .prepare(`UPDATE remote_placements SET created_at = '2020-01-01 00:00:00' WHERE task_id = ?`)
        .run('task_retry')
      reserveRemotePlacement(db, {
        link,
        taskId: 'task_retry',
        requestKey: 'req-2',
        creator: { kind: 'system' }
      })
      expect(getRemotePlacement(db, 'task_retry')?.created_at).toBe('2020-01-01 00:00:00')
    } finally {
      db.close()
    }
  })
})
