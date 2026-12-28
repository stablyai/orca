import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { OrchestrationDb } from '../orchestration-db'
import { openRemoteRunLink } from './remote-run-links'
import { getRemotePlacement } from './remote-placement-hold'
import { assertRemotePlacementSend } from './remote-placement-send'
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
  const identity = (sendAttempt: number) => ({
    taskId: 'task',
    requestKey: 'request',
    conversationId: link.conversation_id,
    sendAttempt
  })
  const release = (sendAttempt: number) =>
    releaseRemotePlacement(db, 'task', 'request', {
      createdByStart: true,
      conversationId: link.conversation_id,
      sendAttempt
    })
  return { db, connection, server, link, reserve, identity, release }
}

describe('remote starts retain every unresolved transmitted attempt', () => {
  it('fences an older start at the actual socket guard after a same-key refusal deletes its reservation', async () => {
    const f = fixture()
    try {
      const first = f.reserve()
      let wireSends = 0
      const runtime: RemoteOwnedRuntime = {
        getOrchestrationDb: () => f.db,
        resolveOrchestrationWorkerServer: async () => f.server,
        readMachineName: () => 'home',
        getRuntimeId: () => 'runtime',
        parts: { mail: { notifyMessageArrived: () => {} } },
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
          assertRemotePlacementSend(f.db, f.identity(second.sendAttempt))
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
      await expect(
        callRemoteOwnedServer(runtime, f.link, {
          method: 'orchestration.workerStart',
          params: {},
          timeoutMs: 1000,
          whileLink: ['open'],
          beforeSend: () => assertRemotePlacementSend(f.db, f.identity(first.sendAttempt))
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
      assertRemotePlacementSend(f.db, f.identity(first.sendAttempt))
      const second = f.reserve()
      assertRemotePlacementSend(f.db, f.identity(second.sendAttempt))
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

  it.each([
    { createdTask: true, creatorRefusesFirst: true },
    { createdTask: true, creatorRefusesFirst: false },
    { createdTask: false, creatorRefusesFirst: true },
    { createdTask: false, creatorRefusesFirst: false }
  ])(
    'restores the Task from durable creation provenance regardless of final refuser: %j',
    ({ createdTask, creatorRefusesFirst }) => {
      const directory = mkdtempSync(join(tmpdir(), 'remote-task-origin-'))
      const path = join(directory, 'orchestration.db')
      const f = fixture(new OrchestrationDb(path))
      let db = f.db
      try {
        if (!createdTask) {
          db.tasks.createTask({ id: 'task', runId: f.link.run_id, spec: 'existing work' })
        }
        const first = f.reserve()
        assertRemotePlacementSend(db, f.identity(first.sendAttempt))
        const second = f.reserve()
        assertRemotePlacementSend(db, f.identity(second.sendAttempt))
        const early = creatorRefusesFirst ? first : second
        const late = creatorRefusesFirst ? second : first
        releaseRemotePlacement(db, 'task', 'request', {
          createdByStart: createdTask && creatorRefusesFirst,
          sendAttempt: early.sendAttempt
        })
        expect(getRemotePlacement(db, 'task')).toBeDefined()
        db.close()
        db = new OrchestrationDb(path)
        releaseRemotePlacement(db, 'task', 'request', {
          createdByStart: createdTask && !creatorRefusesFirst,
          sendAttempt: late.sendAttempt
        })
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
        releaseRemotePlacement(db, 'task', 'request', {
          createdByStart: true,
          sendAttempt: second.sendAttempt
        })
        if (provenUnsent) {
          expect(getRemotePlacement(db, 'task')).toBeUndefined()
        } else {
          expect(getRemotePlacement(db, 'task')).toBeDefined()
          expect(
            db.db
              .prepare('SELECT state FROM remote_placement_send_attempts WHERE send_attempt=?')
              .get(first.sendAttempt)
          ).toEqual({ state: 'sent' })
          releaseRemotePlacement(db, 'task', 'request', {
            createdByStart: true,
            sendAttempt: first.sendAttempt
          })
          expect(getRemotePlacement(db, 'task')).toBeUndefined()
        }
      } finally {
        db.close()
        rmSync(directory, { recursive: true, force: true })
      }
    }
  )
})
