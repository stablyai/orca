import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { OrchestrationDatabase } from '../orchestration-database'
import { OrchestrationDb } from '../orchestration-db'
import { readWorktreeDispatchStates } from './worktree-dispatch-work-states-read'

describe('worktree dispatch work-state reads', () => {
  let db: OrchestrationDb

  beforeEach(() => {
    db = new OrchestrationDb(':memory:')
  })

  afterEach(() => {
    db.close()
  })

  function seedLocalDispatch(
    worktreeId: string | null,
    outcome: 'dispatched' | 'completed' | 'failed',
    options: {
      resolvedWorktreeId?: string
      hostScope?: string | null
      timestampIso?: string
      createdIso?: string
      effectCreatedAt?: number
    } = {}
  ): string {
    const task = db.tasks.createTask({
      runId: 'run_legacy_local',
      spec: `Task for ${worktreeId ?? options.resolvedWorktreeId ?? 'unknown'}`
    })
    const { dispatch } = db.workerStarts.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: 10,
      taskId: task.id,
      startOptions: {
        agent: 'codex',
        ...(options.resolvedWorktreeId ? { resolvedWorktreeId: options.resolvedWorktreeId } : {})
      }
    })
    if (worktreeId !== null) {
      db.db
        .prepare('UPDATE worker_dispatches SET worktree_id = ? WHERE dispatch_id = ?')
        .run(worktreeId, dispatch.id)
    }
    if (options.hostScope !== undefined) {
      db.db
        .prepare('UPDATE dispatch_contexts SET host_scope = ? WHERE id = ?')
        .run(options.hostScope, dispatch.id)
    }
    if (outcome === 'completed') {
      db.dispatchCompletion.completeDispatch(dispatch.id)
    } else if (outcome === 'failed') {
      db.dispatchCompletion.failDispatch(dispatch.id, 'Exited', { workerProcessExited: true })
    }
    if (options.timestampIso) {
      const created = options.createdIso ?? options.timestampIso
      db.db
        .prepare(
          'UPDATE worker_dispatches SET created_at = ?, updated_at = ? WHERE dispatch_id = ?'
        )
        .run(created, options.timestampIso, dispatch.id)
      db.db
        .prepare('UPDATE dispatch_contexts SET created_at = ?, completed_at = ? WHERE id = ?')
        .run(created, outcome === 'dispatched' ? null : options.timestampIso, dispatch.id)
    }
    if (options.effectCreatedAt !== undefined && worktreeId !== null) {
      db.db.prepare('UPDATE worker_dispatches SET effects = ? WHERE dispatch_id = ?').run(
        JSON.stringify([
          {
            kind: 'worktree',
            action: 'created_child',
            id: worktreeId,
            createdAt: options.effectCreatedAt
          }
        ]),
        dispatch.id
      )
    }
    return dispatch.id
  }

  function seedRemoteAttachment(
    dispatchId: string,
    worktreeId: string,
    outcome: 'ready' | 'succeeded' | 'failed',
    options: { hostScope?: string; createdIso?: string; settledIso?: string } = {}
  ): void {
    db.remoteAttachments.createRemoteDispatchAttachment({
      dispatchId,
      runId: 'run_1',
      taskId: `t_${dispatchId}`,
      homePeerFingerprint: 'fp_1',
      protocolVersion: 1,
      runtimeEpoch: 'ep_1',
      mutationReceipt: {
        callerFingerprint: 'fp_1',
        requestId: `req_${dispatchId}`,
        method: 'remote.attach',
        payloadHash: dispatchId
      }
    })
    db.remoteAttachments.recordRemoteAttachmentStage({
      dispatchId,
      stage: 'worktree_created',
      worktreeId,
      effects: [
        {
          kind: 'worktree',
          action: 'created_child',
          id: worktreeId,
          createdAt: Date.parse('2026-01-01T00:01:00.000Z'),
          hostScope: options.hostScope ?? JSON.stringify({ kind: 'local', hostId: 'local' })
        }
      ]
    })
    db.remoteAuthority.markRemoteAttachmentReady(dispatchId)
    if (outcome !== 'ready') {
      db.relayItems.settleRemoteAttachmentInRelayTransaction(dispatchId, outcome)
    }
    if (options.createdIso) {
      db.db
        .prepare('UPDATE remote_dispatch_attachments SET created_at = ? WHERE dispatch_id = ?')
        .run(options.createdIso, dispatchId)
    }
    if (options.settledIso) {
      db.db
        .prepare('UPDATE remote_dispatch_attachments SET settled_at = ? WHERE dispatch_id = ?')
        .run(options.settledIso, dispatchId)
    }
  }

  it('stamps settled_at via relay settlement, scopes SSH remote attachments, excludes home-side federated rows, and ignores mutable updated_at release bumps', () => {
    const wtDone = 'repo-1::/ws/wt-fed-done'
    const wtLive = 'repo-1::/ws/wt-fed-live'
    const wtFedBump = 'repo-1::/ws/wt-fed-bump'
    const wtSshTwin = 'repo-1::/srv/fed-ssh/wt-twin'
    const wtHomeFed = 'repo-1::/ws/wt-home-fed'
    const wtLocalBump = 'repo-1::/ws/wt-local-bump'
    const wtRetry = 'repo-1::/ws/wt-retry'

    // M1: Real relay settlement stamps settled_at atomically.
    seedRemoteAttachment('ctx_fed_1', wtDone, 'succeeded')
    expect(
      db.db
        .prepare('SELECT settled_at FROM remote_dispatch_attachments WHERE dispatch_id = ?')
        .get('ctx_fed_1')
    ).toMatchObject({ settled_at: expect.any(String) })

    seedRemoteAttachment('ctx_fed_2', wtLive, 'succeeded')
    seedRemoteAttachment('ctx_fed_3', wtLive, 'ready')

    // R2-M3: Bumping updated_at on an older succeeded remote attachment or local dispatch never outranks a newer failure.
    seedRemoteAttachment('ctx_fed_old', wtFedBump, 'succeeded', {
      createdIso: '2026-01-01T00:01:00.000Z',
      settledIso: '2026-01-01T00:01:05.000Z'
    })
    seedRemoteAttachment('ctx_fed_new', wtFedBump, 'failed', {
      createdIso: '2026-01-01T00:03:00.000Z',
      settledIso: '2026-01-01T00:03:05.000Z'
    })
    db.db
      .prepare('UPDATE remote_dispatch_attachments SET updated_at = ? WHERE dispatch_id = ?')
      .run('2026-01-01T00:09:00.000Z', 'ctx_fed_old')

    const oldLocalSuccess = seedLocalDispatch(wtLocalBump, 'completed', {
      timestampIso: '2026-01-01T00:01:00.000Z'
    })
    seedLocalDispatch(wtLocalBump, 'failed', { timestampIso: '2026-01-01T00:03:00.000Z' })
    db.db
      .prepare('UPDATE worker_dispatches SET updated_at = ? WHERE dispatch_id = ?')
      .run('2026-01-01T00:09:00.000Z', oldLocalSuccess)

    // M2: SSH federated attachment binds only to ssh:box-2, never its local repo::path twin.
    seedRemoteAttachment('ctx_fed_ssh', wtSshTwin, 'succeeded', {
      hostScope: JSON.stringify({ kind: 'ssh', targetId: 'box-2' })
    })

    // Home-side federated dispatch must not complete the home machine's checkout.
    const homeFedId = seedLocalDispatch(wtHomeFed, 'completed')
    db.db
      .prepare(
        `INSERT INTO federated_dispatches (dispatch_id, environment_id, environment_name, peer_fingerprint)
         VALUES (?, 'env-1', 'Remote', 'fp_1')`
      )
      .run(homeFedId)

    // Pending retry with NULL worktree_id and start_options.resolvedWorktreeId vetoes prior completion.
    seedLocalDispatch(wtRetry, 'completed', { timestampIso: '2026-01-01T00:01:00.000Z' })
    seedLocalDispatch(null, 'dispatched', {
      resolvedWorktreeId: wtRetry,
      timestampIso: '2026-01-01T00:02:00.000Z'
    })

    const result = readWorktreeDispatchStates(db, [
      { key: 'done', worktreeId: wtDone, hostId: 'local' },
      { key: 'live', worktreeId: wtLive, hostId: 'local' },
      { key: 'fed-bump', worktreeId: wtFedBump, hostId: 'local' },
      { key: 'local-bump', worktreeId: wtLocalBump, hostId: 'local' },
      { key: 'ssh', worktreeId: wtSshTwin, hostId: 'ssh:box-2' },
      { key: 'ssh-local-twin', worktreeId: wtSshTwin, hostId: 'local' },
      { key: 'home-fed', worktreeId: wtHomeFed, hostId: 'local' },
      { key: 'retry', worktreeId: wtRetry, hostId: 'local' }
    ])
    expect(result.unavailable).toBe(false)
    expect(result.statesByKey.get('done')?.latestDispatchStatus).toBe('completed')
    expect(result.statesByKey.get('live')?.hasUnsettledDispatch).toBe(true)
    expect(result.statesByKey.get('fed-bump')?.latestDispatchStatus).toBe('failed')
    expect(result.statesByKey.get('local-bump')?.latestDispatchStatus).toBe('failed')
    expect(result.statesByKey.get('ssh')?.latestDispatchStatus).toBe('completed')
    expect(result.statesByKey.get('ssh-local-twin')).toBeUndefined()
    expect(result.statesByKey.get('home-fed')).toBeUndefined()
    expect(result.statesByKey.get('retry')?.hasUnsettledDispatch).toBe(true)
  })

  it('fences prior-checkout dispatches (settled later or still unsettled) from replacement checkouts while preserving genuine creating starts', () => {
    const t1 = Date.parse('2026-01-01T00:01:00.000Z')
    const t2 = Date.parse('2026-01-01T00:05:00.000Z')
    const wtSettledAfterReplace = 'repo-1::/ws/wt-settled-after-replace'
    const wtUnsettledFromPrior = 'repo-1::/ws/wt-unsettled-prior'
    const wtGenuineCreator = 'repo-1::/ws/wt-genuine-creator'

    // M3: Old child created at T1 settles at T3 > T2 -> must NOT bleed into replacement checkout created at T2.
    seedLocalDispatch(wtSettledAfterReplace, 'completed', {
      createdIso: '2026-01-01T00:01:00.000Z',
      timestampIso: '2026-01-01T00:06:00.000Z',
      effectCreatedAt: t1
    })
    // M3: Unsettled old child created at T1 -> must NOT bleed into replacement checkout created at T2.
    seedLocalDispatch(wtUnsettledFromPrior, 'dispatched', {
      createdIso: '2026-01-01T00:01:00.000Z',
      timestampIso: '2026-01-01T00:01:00.000Z',
      effectCreatedAt: t1
    })
    // M3: Genuine start creating checkout B at T2 (dispatch created 2s earlier, effect.createdAt === T2) -> MUST match.
    seedLocalDispatch(wtGenuineCreator, 'completed', {
      createdIso: '2026-01-01T00:04:58.000Z',
      timestampIso: '2026-01-01T00:05:10.000Z',
      effectCreatedAt: t2
    })

    const result = readWorktreeDispatchStates(db, [
      { key: 'settled-after', worktreeId: wtSettledAfterReplace, createdAt: t2 },
      { key: 'unsettled-prior', worktreeId: wtUnsettledFromPrior, createdAt: t2 },
      { key: 'genuine-creator', worktreeId: wtGenuineCreator, createdAt: t2 }
    ])
    expect(result.unavailable).toBe(false)
    expect(result.statesByKey.get('settled-after')).toBeUndefined()
    expect(result.statesByKey.get('unsettled-prior')).toBeUndefined()
    expect(result.statesByKey.get('genuine-creator')?.latestDispatchStatus).toBe('completed')
  })

  it('preserves NULL settled_at on stage-only release updates and fails closed when unknown-settlement remote failures compete with local completions', () => {
    const wtRelease = 'repo-1::/ws/wt-stage-release'
    const wtTransition = 'repo-1::/ws/wt-stage-transition'
    const wtAmbiguous = 'repo-1::/ws/wt-ambiguous-null'
    const wtLoneUpgraded = 'repo-1::/ws/wt-lone-upgraded'

    // Upgraded terminal attachment with NULL settled_at: stage-only `released` must not stamp settled_at.
    seedRemoteAttachment('ctx_rel_null', wtRelease, 'failed')
    db.db
      .prepare('UPDATE remote_dispatch_attachments SET settled_at = NULL WHERE dispatch_id = ?')
      .run('ctx_rel_null')
    db.remoteAttachments.recordRemoteAttachmentStage({
      dispatchId: 'ctx_rel_null',
      stage: 'released',
      state: 'failed'
    })
    expect(
      db.db
        .prepare('SELECT settled_at FROM remote_dispatch_attachments WHERE dispatch_id = ?')
        .get('ctx_rel_null')
    ).toEqual({ settled_at: null })

    // Live attachment entering terminal state via stage update stamps settled_at.
    seedRemoteAttachment('ctx_stage_fail', wtTransition, 'ready')
    db.remoteAttachments.recordRemoteAttachmentStage({
      dispatchId: 'ctx_stage_fail',
      stage: 'released',
      state: 'failed'
    })
    expect(
      db.db
        .prepare('SELECT settled_at FROM remote_dispatch_attachments WHERE dispatch_id = ?')
        .get('ctx_stage_fail')
    ).toMatchObject({ settled_at: expect.any(String) })

    // Older NULL-settled remote failure vs newer local completion must fail closed (not outranked via created_at).
    seedRemoteAttachment('ctx_ambig_fail', wtAmbiguous, 'failed', {
      createdIso: '2026-01-01T00:01:00.000Z'
    })
    db.db
      .prepare('UPDATE remote_dispatch_attachments SET settled_at = NULL WHERE dispatch_id = ?')
      .run('ctx_ambig_fail')
    seedLocalDispatch(wtAmbiguous, 'completed', { timestampIso: '2026-01-01T00:05:00.000Z' })

    // Lone upgraded succeeded attachment with NULL settled_at still completes when uncontested.
    seedRemoteAttachment('ctx_lone_ok', wtLoneUpgraded, 'succeeded', {
      createdIso: '2026-01-01T00:01:00.000Z'
    })
    db.db
      .prepare('UPDATE remote_dispatch_attachments SET settled_at = NULL WHERE dispatch_id = ?')
      .run('ctx_lone_ok')

    const result = readWorktreeDispatchStates(db, [
      { key: 'ambig', worktreeId: wtAmbiguous, hostId: 'local' },
      { key: 'lone', worktreeId: wtLoneUpgraded, hostId: 'local' }
    ])
    expect(result.unavailable).toBe(false)
    expect(result.statesByKey.get('ambig')?.latestDispatchStatus).toBe('failed')
    expect(result.statesByKey.get('lone')?.latestDispatchStatus).toBe('completed')
  })

  it('distinguishes ENOENT from stat errors and promotes receipt-opened DBs in OrchestrationDatabase.openExistingAsync', async () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'orca-orch-probe-'))
    try {
      const blockingFile = join(tempDir, 'not-a-dir')
      writeFileSync(blockingFile, 'x')
      const makeHost = (path: string, onStartServices = () => {}) => ({
        path: () => path,
        liveness: {
          isLiveHandle: () => false,
          isLivePane: () => false,
          waitedMailboxes: () => []
        },
        getItemDispatchHolds: () => ({
          writeRevision: () => 0,
          readHeldDispatches: async () => new Set<string>()
        }),
        startServices: onStartServices,
        stopDelivery: () => {},
        releaseForConversion: () => {}
      })
      expect(
        await new OrchestrationDatabase(makeHost(join(tempDir, 'absent.db'))).openExistingAsync()
      ).toBeNull()
      await expect(
        new OrchestrationDatabase(
          makeHost(join(blockingFile, 'orchestration.db'))
        ).openExistingAsync()
      ).rejects.toThrow(/ENOTDIR|EACCES|ENOENT|not a directory/i)

      // Receipt-opened DB with orchestration state must promote services when probed via openExistingAsync().
      const existingPath = join(tempDir, 'receipt-opened.db')
      let servicesStarted = false
      const managed = new OrchestrationDatabase(
        makeHost(existingPath, () => {
          servicesStarted = true
        })
      )
      const receiptDb = managed.openForReceipts()
      try {
        receiptDb.tasks.createTask({ runId: 'run_legacy_local', spec: 'Promote me' })
        expect(servicesStarted).toBe(false)
        expect(await managed.openExistingAsync()).toBe(receiptDb)
        expect(servicesStarted).toBe(true)
      } finally {
        await managed.maintainForQuit(false)
        receiptDb.close()
      }
    } finally {
      rmSync(tempDir, { recursive: true, force: true })
    }
  })
})
