import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import Database from '../../../../sqlite/sync-database'
import { OrchestrationDb } from '../orchestration-db'
import { openRemoteRunLink } from './remote-run-links'
import { getRemotePlacement, markRemotePlacementNeverSent } from './remote-placement-hold'
import {
  reserveRemotePlacement,
  releaseRemotePlacement,
  recordRemoteStart
} from './remote-placements'
import {
  callRemoteOwnedServer,
  type RemoteOwnedRuntime
} from '../../federation/remote-owned/remote-owned-calls'
import { pairedOrchestrationPeers } from '../../federation/environment-transport'

function fixture(db = new OrchestrationDb(':memory:')) {
  const connection = {
    endpoint: 'ws://fixture',
    hostPublicKeyB64: 'server-key',
    credential: { kind: 'token' as const, deviceToken: 'device-token' }
  }
  const server = {
    environmentId: 'env',
    name: 'server',
    pairingRevision: 1,
    ...pairedOrchestrationPeers(connection.hostPublicKeyB64, connection.credential.deviceToken)
  }
  const run = db.runs.createRun({
    objective: 'race',
    coordinatorHandle: 'coordinator',
    coordinatorPaneKey: null
  })
  const link = openRemoteRunLink(db, run.id, server)
  const reserve = () =>
    reserveRemotePlacement(db, {
      link,
      taskId: 'task',
      requestKey: 'request',
      creator: { kind: 'system' },
      create: { spec: 'work' }
    })
  const release = (sendAttempt: number, createdByStart = true, on = db) =>
    releaseRemotePlacement(
      on,
      { taskId: 'task', requestKey: 'request', conversationId: link.conversation_id, sendAttempt },
      { createdByStart }
    )
  return { db, connection, server, link, reserve, release }
}

describe('remote starts retain every unresolved transmitted attempt', () => {
  it('fences an older start at the actual socket guard after a same-key refusal deletes its reservation', async () => {
    const f = fixture()
    try {
      const first = f.reserve()
      let wireSends = 0
      const runtime: RemoteOwnedRuntime = {
        readMachineName: () => 'home',
        getRuntimeId: () => 'runtime',
        parts: {
          mail: { notifyMessageArrived: () => {} },
          orchestration: {
            coordinatorApprovalsEnabled: () => false,
            getOrchestrationDb: () => f.db,
            resolveOrchestrationWorkerServer: async () => f.server,
            callOrchestrationWorkerServer: async (
              _id,
              _method,
              _params,
              _timeout,
              _envelope,
              options
            ) => {
              const guard = await options!.prepareGuard!(f.connection)
              const second = f.reserve()
              second.claimSend()
              f.release(second.sendAttempt)
              expect(getRemotePlacement(f.db, 'task')).toBeUndefined()
              if (typeof guard === 'function') {
                guard()
              } else {
                guard.validate()
                guard.beforeSend?.()
              }
              wireSends++
              return {}
            }
          }
        }
      }
      await expect(
        callRemoteOwnedServer(runtime, f.link, {
          method: 'orchestration.workerStart',
          params: {},
          timeoutMs: 1000,
          whileLink: ['open'],
          beforeSend: first.claimSend
        })
      ).rejects.toMatchObject({ code: 'consumer_fenced', data: { effectsApplied: false } })
      expect(wireSends).toBe(0)
      expect(f.db.tasks.getTask('task')?.status).toBe('failed')
    } finally {
      f.db.close()
    }
  })

  it('adopts an already transmitted older receipt after the newest same-key attempt is refused', () => {
    const f = fixture()
    try {
      const first = f.reserve()
      first.claimSend()
      const second = f.reserve()
      second.claimSend()
      f.release(second.sendAttempt)
      expect(getRemotePlacement(f.db, 'task')?.state).toBe('reserved')
      expect(f.db.tasks.getTask('task')?.status).toBe('dispatched')
      expect(
        recordRemoteStart(f.db, {
          conversationId: f.link.conversation_id,
          taskId: 'task',
          requestKey: 'request',
          dispatchId: 'accepted-first'
        })?.dispatch_id
      ).toBe('accepted-first')
      expect(getRemotePlacement(f.db, 'task')?.dispatch_id).toBe('accepted-first')
    } finally {
      f.db.close()
    }
  })

  it.each([true, false])(
    'frees the Task only once every send is refused, across a restart (Task made by the start: %s)',
    (createdTask) => {
      const directory = mkdtempSync(join(tmpdir(), 'remote-task-origin-'))
      const path = join(directory, 'orchestration.db')
      const f = fixture(new OrchestrationDb(path))
      let db = f.db
      try {
        if (!createdTask) {
          db.tasks.createTask({ id: 'task', runId: f.link.run_id, spec: 'existing work' })
        }
        const first = f.reserve()
        first.claimSend()
        const second = f.reserve()
        second.claimSend()
        f.release(second.sendAttempt, createdTask)
        expect(getRemotePlacement(db, 'task')).toBeDefined()
        db.close()
        db = new OrchestrationDb(path)
        f.release(first.sendAttempt, createdTask, db)
        expect(getRemotePlacement(db, 'task')).toBeUndefined()
        expect(db.tasks.getTask('task')?.status).toBe(createdTask ? 'failed' : 'ready')
        expect(
          db.db
            .prepare('SELECT state FROM remote_placement_send_attempts ORDER BY send_attempt')
            .all()
        ).toEqual([{ state: 'refused' }, { state: 'refused' }])
      } finally {
        db.close()
        rmSync(directory, { recursive: true, force: true })
      }
    }
  )

  it('frees the Task when an earlier send was claimed at the socket but proven never to have left', () => {
    const f = fixture()
    try {
      const first = f.reserve()
      first.claimSend()
      markRemotePlacementNeverSent(f.db, 'task', 'request', first.sendAttempt)
      const second = f.reserve()
      second.claimSend()
      f.release(second.sendAttempt)
      expect(getRemotePlacement(f.db, 'task')).toBeUndefined()
    } finally {
      f.db.close()
    }
  })

  it('keeps the Task held for a send an older Orca made on the same file', () => {
    const directory = mkdtempSync(join(tmpdir(), 'remote-older-orca-'))
    const path = join(directory, 'orchestration.db')
    const f = fixture(new OrchestrationDb(path))
    let db = f.db
    try {
      markRemotePlacementNeverSent(db, 'task', 'request', f.reserve().sendAttempt)
      db.close()
      const older = new Database(path)
      older.exec(
        "UPDATE remote_placements SET never_sent_at=NULL,send_attempt=2 WHERE task_id='task'"
      )
      older.close()
      db = new OrchestrationDb(path)
      const retry = reserveRemotePlacement(db, {
        link: f.link,
        taskId: 'task',
        requestKey: 'request',
        creator: { kind: 'system' }
      })
      f.release(retry.sendAttempt, true, db)
      expect(getRemotePlacement(db, 'task')?.state).toBe('reserved')
      f.release(2, true, db)
      expect(getRemotePlacement(db, 'task')).toBeUndefined()
    } finally {
      db.close()
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it.each([false, true])(
    'reopens legacy reservations conservatively (proven unsent: %s)',
    (provenUnsent) => {
      const directory = mkdtempSync(join(tmpdir(), 'remote-legacy-witness-'))
      const path = join(directory, 'orchestration.db')
      const f = fixture(new OrchestrationDb(path))
      const first = f.reserve()
      if (provenUnsent) {
        f.db.db
          .prepare(
            "UPDATE remote_placements SET never_sent_at='2026-12-09T12:00:00.000Z' WHERE task_id='task'"
          )
          .run()
      }
      f.db.db.exec('DROP TABLE remote_placement_send_attempts')
      f.db.close()
      const db = new OrchestrationDb(path)
      try {
        const second = reserveRemotePlacement(db, {
          link: f.link,
          taskId: 'task',
          requestKey: 'request',
          creator: { kind: 'system' }
        })
        f.release(second.sendAttempt, true, db)
        if (provenUnsent) {
          expect(getRemotePlacement(db, 'task')).toBeUndefined()
        } else {
          expect(getRemotePlacement(db, 'task')).toBeDefined()
          expect(
            db.db
              .prepare('SELECT state FROM remote_placement_send_attempts WHERE send_attempt=?')
              .get(first.sendAttempt)
          ).toEqual({ state: 'sent' })
          f.release(first.sendAttempt, true, db)
          expect(getRemotePlacement(db, 'task')).toBeUndefined()
        }
      } finally {
        db.close()
        rmSync(directory, { recursive: true, force: true })
      }
    }
  )
})
