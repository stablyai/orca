import { describe, expect, it } from 'vitest'
import { OrchestrationDb } from '../../db/orchestration-db'

describe('worker-readonly worktree overlap & settled_at', () => {
  it('catches older-rowid late-bound local sibling overlaps and ignores post-settlement remote updated_at bumps', () => {
    const db = new OrchestrationDb(':memory:')
    try {
      const run = db.createRun({
        objective: 'Overlap bounds',
        coordinatorHandle: 'term_coord',
        coordinatorPaneKey: 'pane:coord'
      })
      const creator = { kind: 'terminal' as const, handle: 'term_coord', paneKey: 'pane:coord' }
      // Major #6a: older-rowid sibling completes AFTER newer readonly worker started -> overlapped.
      const older = db.createStartingWorkerDispatch({
        creator,
        maxDepth: 2,
        taskSpec: 'Late-bound older sibling',
        taskRunId: run.id,
        startOptions: { readonly: false },
        runtimeEpoch: 'rt-1'
      })
      const newer = db.createStartingWorkerDispatch({
        creator,
        maxDepth: 2,
        taskSpec: 'Newer readonly worker',
        taskRunId: run.id,
        startOptions: { readonly: true },
        runtimeEpoch: 'rt-1'
      })
      db.prepareStartingWorkerAuthority({
        dispatchId: older.dispatch.id,
        worktreeId: 'wt-overlap',
        handle: 'term-old',
        paneKey: 'pane:old',
        processIncarnation: 'inc-old',
        effects: [],
        setupState: 'not_applicable'
      })
      db.prepareStartingWorkerAuthority({
        dispatchId: newer.dispatch.id,
        worktreeId: 'wt-overlap',
        handle: 'term-new',
        paneKey: 'pane:new',
        processIncarnation: 'inc-new',
        effects: [],
        setupState: 'not_applicable'
      })
      db.db
        .prepare(
          `UPDATE dispatch_contexts
           SET status = 'completed', created_at = '2026-01-01 10:00:00', completed_at = '2026-01-01 10:00:05'
           WHERE id = ?`
        )
        .run(older.dispatch.id)
      db.db
        .prepare(`UPDATE dispatch_contexts SET created_at = '2026-01-01 10:00:02' WHERE id = ?`)
        .run(newer.dispatch.id)
      expect(db.hasConcurrentWorkerInWorktree('wt-overlap', newer.dispatch.id)).toBe(true)

      // Sequential same-second run (older finished at or before newer started) is NOT an overlap.
      db.db
        .prepare(`UPDATE dispatch_contexts SET completed_at = '2026-01-01 10:00:02' WHERE id = ?`)
        .run(older.dispatch.id)
      expect(db.hasConcurrentWorkerInWorktree('wt-overlap', newer.dispatch.id)).toBe(false)

      // Major #6b: settled remote attachment whose updated_at is bumped later does not trigger false overlap.
      db.createRemoteDispatchAttachment({
        runId: 'run-home',
        dispatchId: 'ctx_settled_remote',
        taskId: 'task_settled_remote',
        homePeerFingerprint: 'fp-home',
        protocolVersion: 3,
        runtimeEpoch: 'rt-1',
        depth: 1,
        readonly: false,
        mutationReceipt: {
          callerFingerprint: 'fp-home',
          requestId: 'req-settled-remote',
          method: 'orchestration.federationAttachStart',
          payloadHash: 'hash-sr'
        }
      })
      db.prepareRemoteAttachmentAuthority({
        dispatchId: 'ctx_settled_remote',
        worktreeId: 'wt-remote-seq',
        terminalHandle: 'term-r1',
        paneKey: 'pane:r1',
        processIncarnation: 'inc-r1',
        effects: [],
        setupState: 'not_applicable',
        terminalOwnership: 'created'
      })
      db.markRemoteAttachmentReady('ctx_settled_remote', [])
      db.settleRemoteAttachmentInRelayTransaction('ctx_settled_remote', 'succeeded')
      const settledRow = db.getRemoteDispatchAttachment('ctx_settled_remote')!
      expect(settledRow.settled_at).toBeTruthy()
      db.db
        .prepare(
          `UPDATE remote_dispatch_attachments
           SET created_at = '2026-01-01 09:00:00', settled_at = '2026-01-01 09:05:00'
           WHERE dispatch_id = ?`
        )
        .run('ctx_settled_remote')
      // Simulate post-settlement sync/setup metadata bumping updated_at to the future.
      db.db
        .prepare(
          `UPDATE remote_dispatch_attachments SET updated_at = '2026-01-01 12:00:00' WHERE dispatch_id = ?`
        )
        .run('ctx_settled_remote')

      const laterLocal = db.createStartingWorkerDispatch({
        creator,
        maxDepth: 2,
        taskSpec: 'Later local readonly worker',
        taskRunId: run.id,
        startOptions: { readonly: true },
        runtimeEpoch: 'rt-1'
      })
      db.prepareStartingWorkerAuthority({
        dispatchId: laterLocal.dispatch.id,
        worktreeId: 'wt-remote-seq',
        handle: 'term-l2',
        paneKey: 'pane:l2',
        processIncarnation: 'inc-l2',
        effects: [],
        setupState: 'not_applicable'
      })
      db.db
        .prepare(`UPDATE dispatch_contexts SET created_at = '2026-01-01 10:00:00' WHERE id = ?`)
        .run(laterLocal.dispatch.id)
      expect(db.hasConcurrentWorkerInWorktree('wt-remote-seq', laterLocal.dispatch.id)).toBe(false)
    } finally {
      db.close()
    }
  })
})
