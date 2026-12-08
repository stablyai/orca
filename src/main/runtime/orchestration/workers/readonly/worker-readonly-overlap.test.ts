import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { formatWorkerStart } from '../../../../../cli/orchestration/workers/worker-output'
import type { WorkerReadOnlyVerification } from '../../../../../shared/orchestration/workers/worker-readonly-contract'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import { OrchestrationDb } from '../../db/orchestration-db'
import { isKnownRemoteStartFailure } from '../../legacy-remote-home/federated-worker-start-receipts'
import { sendRemoteMessage } from '../../legacy-remote/send-remote'
import {
  captureReadOnlyGitSnapshot,
  compareReadOnlyGitSnapshots,
  parseWorkerReadOnlyStartOptions
} from './worker-readonly-git-snapshot'
import { fitReadOnlyVerificationToRelayBudget } from './worker-readonly-guarantee'
import {
  captureReadOnlyBaselineBeforeCarriedBrief,
  createLocalReadOnlyTracker
} from './worker-readonly-orchestration'
import { registerWorkerStartWait } from '../../../rpc/methods/orchestration/worker/start/readiness/worker-start-waits'

const tempDirs: string[] = []

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function initGitRepo(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'orca-ro-r2-'))
  tempDirs.push(dir)
  execFileSync('git', ['init', '-b', 'main'], { cwd: dir, stdio: 'ignore' })
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir, stdio: 'ignore' })
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: dir, stdio: 'ignore' })
  writeFileSync(path.join(dir, 'tracked.txt'), 'initial\n', 'utf8')
  execFileSync('git', ['add', '.'], { cwd: dir, stdio: 'ignore' })
  execFileSync('git', ['commit', '-m', 'init'], { cwd: dir, stdio: 'ignore' })
  return dir
}

describe('worker-readonly worktree overlap, relay bounds, and carried-brief timing', () => {
  it('normalizes ISO T...Z completed_at vs SQLite datetime created_at with julianday and ignores post-settlement remote updated_at bumps', () => {
    const db = new OrchestrationDb(':memory:')
    try {
      const run = db.createRun({
        objective: 'Overlap bounds',
        coordinatorHandle: 'term_coord',
        coordinatorPaneKey: 'pane:coord'
      })
      const creator = { kind: 'terminal' as const, handle: 'term_coord', paneKey: 'pane:coord' }
      const older = db.createStartingWorkerDispatch({
        creator,
        maxDepth: 2,
        taskSpec: 'Older sibling',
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

      // Real production timestamp formats: completed_at is ISO `T...Z` while created_at is SQLite `YYYY-MM-DD HH:MM:SS`.
      // Earlier completion on the same day (even 1ms before the creation second) must NOT falsely compare greater.
      db.db
        .prepare(
          `UPDATE dispatch_contexts
           SET status = 'completed', created_at = '2026-01-01 07:30:00', completed_at = '2026-01-01T08:59:59.999Z'
           WHERE id = ?`
        )
        .run(older.dispatch.id)
      db.db
        .prepare(`UPDATE dispatch_contexts SET created_at = '2026-01-01 09:00:00' WHERE id = ?`)
        .run(newer.dispatch.id)
      expect(db.hasConcurrentWorkerInWorktree('wt-overlap', newer.dispatch.id)).toBe(false)

      // Same-second ISO completion is conservatively treated as overlapping because created_at has 1-second resolution.
      db.db
        .prepare(
          `UPDATE dispatch_contexts SET completed_at = '2026-01-01T09:00:00.250Z' WHERE id = ?`
        )
        .run(older.dispatch.id)
      expect(db.hasConcurrentWorkerInWorktree('wt-overlap', newer.dispatch.id)).toBe(true)

      // Older-rowid late-bound sibling that genuinely completed AFTER newer started IS an overlap.
      db.db
        .prepare(
          `UPDATE dispatch_contexts SET completed_at = '2026-01-01T09:05:00.000Z' WHERE id = ?`
        )
        .run(older.dispatch.id)
      expect(db.hasConcurrentWorkerInWorktree('wt-overlap', newer.dispatch.id)).toBe(true)

      // Settled remote attachment whose updated_at is bumped later does not trigger false overlap.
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
           SET created_at = '2026-01-01 09:00:00', settled_at = '2026-01-01 09:05:00', updated_at = '2026-01-01 12:00:00'
           WHERE dispatch_id = ?`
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

  it('bounds 2,000-file violation lists under the 64 KiB federated relay cap and revalidates remote attachment state after git await', async () => {
    const repo = initGitRepo()
    const db = new OrchestrationDb(':memory:')
    try {
      const baseline = await captureReadOnlyGitSnapshot(repo, { sharedWorktree: false })

      // 1. 2,000 untracked files + 1 modified tracked file never blow the 64 KiB relay envelope cap.
      db.createRemoteDispatchAttachment({
        runId: 'run-home',
        dispatchId: 'ctx_big_violation',
        taskId: 'task_big_violation',
        homePeerFingerprint: 'fp-home',
        protocolVersion: 1,
        runtimeEpoch: 'rt-1',
        depth: 1,
        readonly: true,
        mutationReceipt: {
          callerFingerprint: 'fp-home',
          requestId: 'req-big-v',
          method: 'orchestration.federationAttachStart',
          payloadHash: 'hash-bv'
        }
      })
      db.recordRemoteAttachmentReadOnlyBaseline('ctx_big_violation', baseline)
      db.prepareRemoteAttachmentAuthority({
        dispatchId: 'ctx_big_violation',
        worktreeId: 'wt-big',
        terminalHandle: 'term-big',
        paneKey: 'pane:big',
        processIncarnation: 'inc-big',
        effects: [],
        setupState: 'not_applicable',
        terminalOwnership: 'created'
      })
      db.markRemoteAttachmentReady('ctx_big_violation', [])
      for (let i = 0; i < 2000; i += 1) {
        writeFileSync(
          path.join(repo, `generated_readonly_violation_file_${String(i).padStart(4, '0')}.txt`),
          'x\n',
          'utf8'
        )
      }
      writeFileSync(path.join(repo, 'tracked.txt'), 'mutated\n', 'utf8')

      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: sendRemoteMessage reads only showManagedTerminalWorkspace for git snapshot resolution.
      const runtime = {
        showManagedTerminalWorkspace: async () => ({ path: repo, hostId: 'local' })
      } as unknown as OrcaRuntimeService

      const largeBody = 'R'.repeat(55 * 1024)
      const sent = await sendRemoteMessage({
        params: {
          from: 'term-big',
          type: 'worker_done',
          subject: 'Done with many files',
          body: largeBody,
          payload: JSON.stringify({
            taskId: 'task_big_violation',
            dispatchId: 'ctx_big_violation',
            outcome: 'succeeded'
          })
        },
        runtime,
        db,
        from: 'term-big',
        senderPaneKey: 'pane:big',
        remoteAttachment: db.getRemoteDispatchAttachment('ctx_big_violation')!,
        processIncarnation: 'inc-big'
      })
      expect(sent.readonlyVerification).toMatchObject({
        status: 'violation',
        gitIgnoredExcluded: true,
        readonlyViolation: {
          truncated: true,
          modified: ['tracked.txt'],
          totalCounts: { added: 2000, modified: 1, deleted: 0 }
        }
      })
      const relayItem = db.getFederationRelayItem(
        'ctx_big_violation',
        'to_home',
        sent.relay.sequence
      )
      expect(relayItem).toBeTruthy()
      expect(Buffer.byteLength(relayItem!.payload, 'utf8')).toBeLessThanOrEqual(64 * 1024)
      expect(relayItem!.payload).toContain(largeBody)

      // 2. If the remote attachment stops while async Git verification is awaiting, sendRemoteMessage refuses to enqueue.
      db.createRemoteDispatchAttachment({
        runId: 'run-home',
        dispatchId: 'ctx_stop_during_git',
        taskId: 'task_stop_during_git',
        homePeerFingerprint: 'fp-home',
        protocolVersion: 1,
        runtimeEpoch: 'rt-1',
        depth: 1,
        readonly: true,
        mutationReceipt: {
          callerFingerprint: 'fp-home',
          requestId: 'req-stop-git',
          method: 'orchestration.federationAttachStart',
          payloadHash: 'hash-sg'
        }
      })
      db.recordRemoteAttachmentReadOnlyBaseline('ctx_stop_during_git', baseline)
      db.prepareRemoteAttachmentAuthority({
        dispatchId: 'ctx_stop_during_git',
        worktreeId: 'wt-stop',
        terminalHandle: 'term-stop',
        paneKey: 'pane:stop',
        processIncarnation: 'inc-stop',
        effects: [],
        setupState: 'not_applicable',
        terminalOwnership: 'created'
      })
      db.markRemoteAttachmentReady('ctx_stop_during_git', [])
      const snapshotBeforeStop = db.getRemoteDispatchAttachment('ctx_stop_during_git')!
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: sendRemoteMessage reads only showManagedTerminalWorkspace for git snapshot resolution.
      const stopDuringGitRuntime = {
        showManagedTerminalWorkspace: async () => {
          db.beginRemoteAttachmentStop('ctx_stop_during_git')
          db.settleRemoteAttachmentStop('ctx_stop_during_git')
          return { path: repo, hostId: 'local' }
        }
      } as unknown as OrcaRuntimeService

      await expect(
        sendRemoteMessage({
          params: {
            from: 'term-stop',
            type: 'worker_done',
            subject: 'Late report',
            body: 'Too late.',
            payload: JSON.stringify({
              taskId: 'task_stop_during_git',
              dispatchId: 'ctx_stop_during_git',
              outcome: 'succeeded'
            })
          },
          runtime: stopDuringGitRuntime,
          db,
          from: 'term-stop',
          senderPaneKey: 'pane:stop',
          remoteAttachment: snapshotBeforeStop,
          processIncarnation: 'inc-stop'
        })
      ).rejects.toMatchObject({ code: 'dispatch_inactive' })
      expect(db.getFederationRelayItem('ctx_stop_during_git', 'to_home', 1)).toBeUndefined()
    } finally {
      db.close()
    }
  })

  it('never drops the read-only verification to fit the relay cap: sheds paths and reason, then refuses', () => {
    const violation = {
      readonly: true as const,
      method: 'git_snapshot_only' as const,
      gitCheck: 'violation' as const,
      status: 'violation' as const,
      readonlyViolation: {
        headChanged: false,
        baselineHead: 'a',
        currentHead: 'a',
        added: Array.from({ length: 50 }, (_, i) => `added_${i}.txt`),
        modified: [],
        deleted: []
      },
      reason: 'r'.repeat(400)
    }
    const envelope = (body: string) => (candidate: WorkerReadOnlyVerification) =>
      JSON.stringify({ body, payload: JSON.stringify({ readonlyVerification: candidate }) })
    const fits = (body: string, max: number) =>
      fitReadOnlyVerificationToRelayBudget(violation, envelope(body), max)
    const { reason: _reason, ...bare } = violation
    const emptyPaths = {
      ...bare,
      readonlyViolation: {
        ...bare.readonlyViolation,
        added: [],
        truncated: true as const,
        totalCounts: { added: 50, modified: 0, deleted: 0 }
      }
    }
    const bareEmptyBytes = Buffer.byteLength(envelope('')(emptyPaths), 'utf8')

    // No room even for an empty path list with its reason: keep status and counts, drop the reason.
    const tight = fits('', bareEmptyBytes)
    expect(tight).toEqual(emptyPaths)
    // A body that leaves no room for the bare verdict is refused, never relayed without it.
    expect(() => fits('', bareEmptyBytes - 1)).toThrow(
      expect.objectContaining({ code: 'relay_quota_exceeded' })
    )
    // A clean verdict near the cap loses only its reason.
    const clean = { ...bare, gitCheck: 'clean' as const, status: 'clean' as const }
    const { readonlyViolation: _v, ...cleanBare } = clean
    const cleanWithReason = { ...cleanBare, reason: 'r'.repeat(400) }
    const cleanBytes = Buffer.byteLength(envelope('')(cleanBare), 'utf8')
    expect(fitReadOnlyVerificationToRelayBudget(cleanWithReason, envelope(''), cleanBytes)).toEqual(
      cleanBare
    )
    expect(() =>
      fitReadOnlyVerificationToRelayBudget(cleanWithReason, envelope(''), cleanBytes - 1)
    ).toThrow(expect.objectContaining({ code: 'relay_quota_exceeded' }))
  })

  it('captures the carried-brief post-Setup baseline once, before brief release or at hand-over, and keeps it across a background wait', async () => {
    const repo = initGitRepo()
    const db = new OrchestrationDb(':memory:')
    try {
      const run = db.createRun({
        objective: 'Carried brief baseline',
        coordinatorHandle: 'term_coord',
        coordinatorPaneKey: 'pane:coord'
      })
      const started = db.createStartingWorkerDispatch({
        creator: { kind: 'terminal', handle: 'term_coord', paneKey: 'pane:coord' },
        maxDepth: 2,
        taskSpec: 'Inspect repo',
        taskRunId: run.id,
        startOptions: { readonly: true },
        runtimeEpoch: 'rt-1'
      })
      const runtime = {
        showManagedTerminalWorkspace: async () =>
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: snapshot lookup reads only path and hostId.
          ({ path: repo, hostId: 'local' }) as never
      }
      const tracker = createLocalReadOnlyTracker({
        runtime,
        db,
        readonly: true,
        createsWorktree: true,
        requestedWorktree: 'new-top-level',
        coordinatorWorktreeId: 'wt-coord',
        dispatchId: started.dispatch.id
      })
      const finalized = await tracker.finalizePlacement(
        'wt-new',
        'terminal',
        'codex',
        false,
        { state: 'running', startupPolicy: 'wait-for-setup' },
        true
      )
      expect(finalized.receipt?.gitSnapshot).toBe('shared_worktree_unverified')

      // Setup outlasts the caller's budget: the background wait that takes over keeps the capture.
      registerWorkerStartWait(started.dispatch.id, async () => undefined)
      // Setup finishes and writes setup-output.txt before the agent calls `orchestration.brief`;
      // concurrent brief calls share one post-Setup capture.
      writeFileSync(path.join(repo, 'setup-output.txt'), 'from-setup\n', 'utf8')
      const [firstBriefReceipt, secondBriefReceipt] = await Promise.all([
        captureReadOnlyBaselineBeforeCarriedBrief(started.dispatch.id),
        captureReadOnlyBaselineBeforeCarriedBrief(started.dispatch.id)
      ])
      expect(firstBriefReceipt?.gitSnapshot).toBe('enabled')
      expect(secondBriefReceipt?.gitSnapshot).toBe('enabled')

      // Worker edits a file AFTER brief release; the later hand-over reuses that capture.
      writeFileSync(path.join(repo, 'worker-edit.txt'), 'from-worker\n', 'utf8')
      const handOverReceipt = await finalized.beforeHandOver?.()
      expect(handOverReceipt?.gitSnapshot).toBe('enabled')

      // Saved baseline includes setup-output.txt (no false positive) and catches worker-edit.txt (no missed write).
      const saved = parseWorkerReadOnlyStartOptions(
        db.getWorkerDispatch(started.dispatch.id)?.start_options
      )
      const current = await captureReadOnlyGitSnapshot(repo, { sharedWorktree: false })
      expect(
        compareReadOnlyGitSnapshots({
          baseline: saved.baseline,
          current,
          sessionPolicy: saved.sessionPolicy
        })
      ).toMatchObject({
        status: 'violation',
        readonlyViolation: { added: ['worker-edit.txt'], modified: [], deleted: [] }
      })

      // Readiness can settle before the brief fetch: the hand-over takes the post-Setup capture itself,
      // so its receipt matches the stored baseline, and the later brief fetch joins that capture.
      const early = db.createStartingWorkerDispatch({
        creator: { kind: 'terminal', handle: 'term_coord', paneKey: 'pane:coord' },
        maxDepth: 2,
        taskSpec: 'Inspect repo again',
        taskRunId: run.id,
        startOptions: { readonly: true },
        runtimeEpoch: 'rt-1'
      })
      const earlyPlaced = await createLocalReadOnlyTracker({
        runtime,
        db,
        readonly: true,
        createsWorktree: true,
        requestedWorktree: 'new-top-level',
        coordinatorWorktreeId: 'wt-coord',
        dispatchId: early.dispatch.id
      }).finalizePlacement(
        'wt-new',
        'terminal',
        'codex',
        false,
        { state: 'running', startupPolicy: 'wait-for-setup' },
        true
      )
      expect((await earlyPlaced.beforeHandOver?.())?.gitSnapshot).toBe('enabled')
      expect(
        parseWorkerReadOnlyStartOptions(db.getWorkerDispatch(early.dispatch.id)?.start_options)
          .baseline
      ).toMatchObject({ kind: 'git', sharedWorktree: false })
      expect(
        (await captureReadOnlyBaselineBeforeCarriedBrief(early.dispatch.id))?.gitSnapshot
      ).toBe('enabled')

      // Minor #7 & #8: incompatible_runtime is a known remote start failure, and CLI text covers all Git-ignored untracked files.
      expect(isKnownRemoteStartFailure('incompatible_runtime')).toBe(true)
      expect(
        formatWorkerStart({
          taskId: 'task_1',
          dispatchId: 'ctx_1',
          state: 'ready',
          readonly: {
            enabled: true,
            enforcement: 'session_policy_and_git_snapshot',
            sessionPolicy: 'enforced',
            gitSnapshot: 'enabled',
            gitIgnoredExcluded: true
          }
        })
      ).toContain('Git-ignored untracked files')
    } finally {
      db.close()
    }
  })
})
