import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { getRemoteDispatch } from '../../runtime/orchestration/db/remote-owned/remote-dispatch-records'
import { claimTaskForStart } from '../../runtime/orchestration/db/tasks/task-start-claim'
import type { PutDelegationAttemptRequest } from '../../../shared/cloud-bots/bot-delegation-wire'
import { FakeSandboxControl } from './cloud-delegation-fake-sc.test-fixture'
import {
  getCloudDelegation,
  oweCloudDelegationCancel,
  reserveCloudDelegation
} from './cloud-delegation-records'
import { delegationPhase, lastDelegationAttempt } from './cloud-delegation-phase'
import { syncCloudDelegations } from './cloud-delegation-sync'
import { settleRemoteAttemptHere } from '../../runtime/orchestration/db/remote-owned/remote-placements'
import {
  cloudDelegationDispatchId,
  cloudDelegationTaskId,
  delegationAttemptId,
  delegationMailId
} from './cloud-delegation-ids'

const CONSUMER_A = 'cdc_desktop_a_000000000000000000000000'
const CONSUMER_B = 'cdc_desktop_b_000000000000000000000000'
const SHA = 'a'.repeat(40)

describe('cloud delegation: reserve, receipt, settle once', () => {
  let dir: string
  let path: string
  let db: OrchestrationDb
  let sc: FakeSandboxControl
  let notified: string[]
  let clock = Date.UTC(2026, 0, 1)

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'cloud-delegation-'))
    path = join(dir, 'orchestration.db')
    db = new OrchestrationDb(path)
    sc = new FakeSandboxControl()
    notified = []
  })

  afterEach(() => {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })

  function sync(consumer = CONSUMER_A, on = db) {
    return syncCloudDelegations({
      db: on,
      client: sc.client(),
      consumer,
      account: 'org_1',
      // Each pass is past any backoff the last one set.
      now: () => (clock += 120_000),
      notify: (to) => notified.push(to)
    })
  }

  function reserve(key = 'key-1', consumer = CONSUMER_A) {
    const run = db.createRun({
      objective: 'Ship',
      coordinatorHandle: 'term_coord',
      coordinatorPaneKey: null
    })
    const dispatchId = cloudDelegationDispatchId(key)
    const attemptId = delegationAttemptId(dispatchId)
    const request: PutDelegationAttemptRequest = {
      v: 1,
      requestId: `put_${attemptId.slice(4)}_0`,
      consumer,
      consumerGeneration: run.consumer_generation,
      originRun: { runRef: run.id, taskRef: cloudDelegationTaskId(key) },
      repo: { url: 'https://github.com/acme/app.git', ref: SHA },
      environment: { environmentId: 'env_0123456789' },
      machineSize: 'standard',
      agent: { id: 'claude', model: 'default' },
      prompt: 'fix the bug',
      maxRuntimeMs: 60_000
    }
    const reserved = reserveCloudDelegation(db, {
      runId: run.id,
      taskId: cloudDelegationTaskId(key),
      dispatchId,
      attemptId,
      requestKey: key,
      consumer,
      consumerGeneration: run.consumer_generation,
      account: 'org_1',
      request: JSON.stringify(request),
      agent: 'claude',
      create: { spec: 'fix the bug' }
    })
    // The row's age is read against the test clock, not the wall clock.
    db.db
      .prepare('UPDATE cloud_delegations SET created_at = ? WHERE dispatch_id = ?')
      .run(new Date(clock).toISOString().slice(0, 19).replace('T', ' '), dispatchId)
    return { run, dispatchId, attemptId, taskId: reserved.task.id }
  }

  function workerDoneMail(runId: string) {
    return z
      .array(z.object({ id: z.string() }))
      .parse(
        db.db
          .prepare(`SELECT id FROM messages WHERE run_id = ? AND type = 'worker_done'`)
          .all(runId)
      )
  }

  it('holds the Task from the reservation, before any answer from Orca Cloud', () => {
    const { taskId, dispatchId } = reserve()
    expect(db.getTask(taskId)?.status).toBe('dispatched')
    expect(getRemoteDispatch(db, dispatchId)).toMatchObject({
      peer_kind: 'cloud',
      worker_state: 'reserving'
    })
    expect(() => claimTaskForStart(db, db.getTask(taskId)!, {})).toThrow()
  })

  it('a host closed after the receipt consumes the stored result once on reopen', async () => {
    const { run, attemptId, taskId } = reserve()
    await sync()
    expect(getCloudDelegation(db, cloudDelegationDispatchId('key-1'))?.state).toBe('accepted')
    db.close()
    // Offline: the worker finishes in Orca Cloud and its result waits there.
    sc.finish(attemptId, 'succeeded', {
      result: {
        outcome: 'succeeded',
        commitSha: 'b'.repeat(40),
        workRef: 'refs/heads/orca/fix',
        summary: 'Fixed it'
      }
    })
    db = new OrchestrationDb(path)
    await sync()
    await sync()
    expect(db.getTask(taskId)?.status).toBe('completed')
    expect(workerDoneMail(run.id).map((m) => m.id)).toEqual([delegationMailId(attemptId)])
    expect(sc.attempts.get(attemptId)?.attempt.consumedGeneration).toBe(run.consumer_generation)
    expect(notified).toEqual([`run:${run.id}`])
  })

  it('a crash after the local commit files no second mail, and the ack is retried', async () => {
    const { run, attemptId } = reserve()
    await sync()
    sc.finish(attemptId, 'succeeded', { result: { outcome: 'succeeded', summary: 'ok' } })
    // The ack lands there but its answer is lost, as a crash right after sending it would leave it.
    sc.drop('consume')
    await sync()
    expect(getCloudDelegation(db, cloudDelegationDispatchId('key-1'))?.consume_owed).toBe(1)
    expect(workerDoneMail(run.id)).toHaveLength(1)
    await sync()
    expect(sc.attempts.get(attemptId)?.attempt.consumedGeneration).toBe(run.consumer_generation)
    expect(workerDoneMail(run.id)).toHaveLength(1)
    expect(getCloudDelegation(db, cloudDelegationDispatchId('key-1'))?.consume_owed).toBe(0)
  })

  it('a crash after D1 accepted the PUT replays the same PUT and starts no second attempt', async () => {
    const { attemptId } = reserve()
    sc.drop('put')
    await sync()
    expect(sc.allocated).toBe(1)
    expect(getCloudDelegation(db, cloudDelegationDispatchId('key-1'))?.state).toBe('reserving')
    await sync()
    expect(sc.allocated).toBe(1)
    expect(getCloudDelegation(db, cloudDelegationDispatchId('key-1'))).toMatchObject({
      state: 'accepted',
      attempt_state: 'accepted'
    })
    expect(sc.attempts.get(attemptId)?.attempt.consumer).toBe(CONSUMER_A)
  })

  it('of two reconnecting desktops, only the consumer installation consumes', async () => {
    const { attemptId } = reserve()
    await sync()
    sc.finish(attemptId, 'succeeded', { result: { outcome: 'succeeded' } })
    const other = new OrchestrationDb(':memory:')
    try {
      const seen = await sync(CONSUMER_B, other)
      expect(seen).toMatchObject({ settled: 0 })
      await expect(
        sc.client().consume(attemptId, {
          v: 1,
          requestId: 'consume_b_00',
          consumer: CONSUMER_B,
          generation: 0
        })
      ).rejects.toMatchObject({ code: 'consumer_mismatch' })
      expect(sc.attempts.get(attemptId)?.attempt.consumedGeneration).toBeNull()
      const listed = await sc.client().listUnconsumed(CONSUMER_B)
      expect(listed).toEqual({ attempts: [], ownedElsewhere: 1 })
    } finally {
      other.close()
    }
    await sync()
    expect(sc.attempts.get(attemptId)?.attempt.consumedGeneration).not.toBeNull()
  })

  it('a worker failure fails the Task and says why', async () => {
    const { run, attemptId, taskId } = reserve()
    await sync()
    sc.finish(attemptId, 'failed', {
      failure: { code: 'setup_failed', message: 'install script exited 1' }
    })
    await sync()
    expect(db.getTask(taskId)?.status).toBe('failed')
    const mail = db.getMessageById(delegationMailId(attemptId))
    expect(mail?.subject).toContain('setup_failed')
    expect(workerDoneMail(run.id)).toHaveLength(1)
  })

  it('a stop before Orca Cloud answered leaves a tombstone, so the replayed PUT allocates nothing', async () => {
    const { dispatchId, taskId } = reserve()
    sc.setOffline(true)
    await sync()
    oweCloudDelegationCancel(db, dispatchId, 'Stopped from Orca.')
    settleRemoteAttemptHere(db, dispatchId, 'stopped')
    sc.setOffline(false)
    await sync()
    expect(sc.allocated).toBe(0)
    expect(getCloudDelegation(db, dispatchId)).toMatchObject({ state: 'settled', cancel_owed: 0 })
    expect(db.getTask(taskId)?.status).toBe('blocked')
  })

  for (const reset of ['resetTasks', 'resetAll'] as const) {
    it(`an orchestration ${reset} cancels the Orca Cloud worker, and its result is acked with no mail`, async () => {
      const { run, attemptId, dispatchId } = reserve()
      await sync()
      db[reset]()
      expect(getCloudDelegation(db, dispatchId)).toMatchObject({ cancel_owed: 1 })
      await sync()
      expect(sc.attempts.get(attemptId)?.attempt.state).toBe('cancelled')
      expect(getCloudDelegation(db, dispatchId)).toMatchObject({
        state: 'settled',
        cancel_owed: 0,
        consume_owed: 0
      })
      expect(workerDoneMail(run.id)).toHaveLength(0)
    })
  }

  it('a stop Orca Cloud refuses outright is not resent forever', async () => {
    const { dispatchId } = reserve()
    await sync()
    sc.attempts.clear()
    oweCloudDelegationCancel(db, dispatchId, 'Stopped from Orca.')
    sc.failCancel = true
    await sync()
    expect(getCloudDelegation(db, dispatchId)?.cancel_owed).toBe(0)
  })

  it("reads a state from a newer Orca Cloud as 'unknown', still in flight", async () => {
    const { dispatchId } = reserve()
    await sync()
    db.db
      .prepare(
        'UPDATE cloud_delegations SET last_attempt = json_set(last_attempt, ?, ?) WHERE dispatch_id = ?'
      )
      .run('$.state', 'migrating', dispatchId)
    const attempt = lastDelegationAttempt(getCloudDelegation(db, dispatchId))
    expect(attempt?.state).toBe('unknown')
    expect(delegationPhase(attempt)).toBe('working')
  })

  it('a 404 well inside the 90-day retention waits instead of giving the Task up', async () => {
    const { attemptId, dispatchId, taskId } = reserve()
    await sync()
    sc.attempts.delete(attemptId)
    clock += 2 * 24 * 60 * 60_000
    await sync()
    expect(db.getTask(taskId)?.status).toBe('dispatched')
    expect(getCloudDelegation(db, dispatchId)).toMatchObject({ state: 'accepted' })
    expect(getCloudDelegation(db, dispatchId)?.last_error).toContain('not_found')
  })

  it('a result Orca Cloud has removed settles the Task as expired, and nothing is left owed', async () => {
    const { run, attemptId, dispatchId, taskId } = reserve()
    await sync()
    sc.attempts.delete(attemptId)
    clock += 91 * 24 * 60 * 60_000
    await sync()
    expect(db.getTask(taskId)?.status).toBe('failed')
    expect(db.getMessageById(delegationMailId(attemptId))?.subject).toContain('expired')
    expect(getCloudDelegation(db, dispatchId)).toMatchObject({ state: 'settled', consume_owed: 0 })
    expect(workerDoneMail(run.id)).toHaveLength(1)
  })

  it('a Run reset since the start receives nothing, and the attempt is still acked', async () => {
    const { run, attemptId } = reserve()
    await sync()
    db.db
      .prepare('UPDATE runs SET consumer_generation = consumer_generation + 1 WHERE id = ?')
      .run(run.id)
    sc.finish(attemptId, 'succeeded', { result: { outcome: 'succeeded' } })
    await sync()
    expect(workerDoneMail(run.id)).toHaveLength(0)
    expect(sc.attempts.get(attemptId)?.attempt.consumedGeneration).toBe(run.consumer_generation)
  })
})
