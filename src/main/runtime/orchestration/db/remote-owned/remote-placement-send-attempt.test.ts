import { describe, expect, it } from 'vitest'
import { OrchestrationDb } from '../orchestration-db'
import { openRemoteRunLink } from './remote-run-links'
import { getRemotePlacement, markRemotePlacementNeverSent } from './remote-placement-hold'
import {
  recordRemoteStart,
  releaseRemotePlacement,
  reserveRemotePlacement
} from './remote-placements'
import { saveCheckpoint, showCheckpoint } from '../runs/run-checkpoint'

describe('remote placement send_attempt fencing', () => {
  it('keeps a failed Dispatch out of a checkpoint until the server answers the retry', () => {
    const db = new OrchestrationDb(':memory:')
    try {
      const run = db.runs.createRun({
        objective: 'review',
        coordinatorHandle: 'term_coord',
        coordinatorPaneKey: null
      })
      const link = openRemoteRunLink(db, run.id, {
        environmentId: 'a',
        name: 'worker-box',
        peerFingerprint: 'peer-a'
      })
      const taskId = db.tasks.createTask({ runId: run.id, spec: 'verify' }).id
      const conversationId = link.conversation_id
      reserveRemotePlacement(db, { link, taskId, requestKey: 'first', creator: { kind: 'system' } })
      recordRemoteStart(db, {
        conversationId,
        taskId,
        requestKey: 'first',
        dispatchId: 'ctx_failed',
        failure: 'worker failed to start'
      })
      reserveRemotePlacement(db, {
        link,
        taskId,
        requestKey: 'retry',
        retryOf: 'ctx_failed',
        creator: { kind: 'system' }
      })
      saveCheckpoint(db.db, run, { ifRevision: 0, taskId, note: 'Waiting for the server' })
      expect(showCheckpoint(db.db, run)).toMatchObject({
        currentTask: { remotePlacement: 'reserved', dispatchId: null },
        taskChanged: false
      })

      recordRemoteStart(db, {
        conversationId,
        taskId,
        requestKey: 'retry',
        dispatchId: 'ctx_retry'
      })
      expect(showCheckpoint(db.db, run)).toMatchObject({
        currentTask: { remotePlacement: 'accepted', dispatchId: 'ctx_retry' },
        taskChanged: true
      })
    } finally {
      db.close()
    }
  })

  it('distinguishes a replacement reservation from a retry before either has a Dispatch id', () => {
    const db = new OrchestrationDb(':memory:')
    try {
      const run = db.runs.createRun({
        objective: 'review',
        coordinatorHandle: 'term_coord',
        coordinatorPaneKey: null
      })
      const task = db.tasks.createTask({ runId: run.id, spec: 'verify' })
      const reserve = (host: string, requestKey: string) =>
        reserveRemotePlacement(db, {
          link: openRemoteRunLink(db, run.id, {
            environmentId: host,
            name: host,
            peerFingerprint: `peer-${host}`
          }),
          taskId: task.id,
          requestKey,
          creator: { kind: 'system' }
        })
      reserve('a', 'original')
      saveCheckpoint(db.db, run, { ifRevision: 0, taskId: task.id, note: 'Wait for review' })
      reserve('a', 'original')
      expect(showCheckpoint(db.db, run).taskChanged).toBe(false)

      releaseRemotePlacement(db, task.id, 'original')
      reserve('b', 'original')
      expect(showCheckpoint(db.db, run).taskChanged).toBe(true)

      saveCheckpoint(db.db, run, { ifRevision: 1, taskId: task.id, note: 'Wait on B' })
      releaseRemotePlacement(db, task.id, 'original')
      reserve('b', 'replacement')
      expect(showCheckpoint(db.db, run).taskChanged).toBe(true)
    } finally {
      db.close()
    }
  })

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
})
