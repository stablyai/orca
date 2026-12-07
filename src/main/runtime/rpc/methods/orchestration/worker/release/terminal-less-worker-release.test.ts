import { afterEach, describe, expect, it, vi } from 'vitest'
import { STRUCTURED_WORKER_HANDLE_PREFIX } from '../../../../../../../shared/orchestration/workers/structured-worker-handle'
import type { Worktree } from '../../../../../../../shared/worktree/types'
import { createWorkspaceCleanupReleasedWorkerLookup } from '../../../../../../ipc/workspace-cleanup/workspace-cleanup-orchestration-workers'
import type { RuntimeStore } from '../../../../../construction/runtime-store-contract'
import type { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../../../../../orca-runtime'
import { dispatchCompletionEpoch } from '../../../../../orchestration/db/dispatch-context/dispatch-completion-epoch'
import { listWorkerCreatedWorktrees } from '../../../../../orchestration/db/worker-dispatch/worker-created-worktrees'
import { bindWorkerTerminal } from '../../../../../orchestration/db/worker-terminal/worker-bound-terminals'
import { releaseRemoteAttachment } from '../../../../../orchestration/legacy-remote/federated-worker-release-host'
import {
  createWorkerReleaseFixture,
  type WorkerReleaseFixture
} from './worker-release.test-fixture'

function stubWorktree(id: string, createdAt: number): Worktree {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: resolveReleasedWorker reads only id, createdAt and branch.
  return { id, branch: 'refs/heads/feat', createdAt } as Worktree
}

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: resolveReleasedWorker reads only getWorktreeLineage.
const stubStore = { getWorktreeLineage: () => undefined } as unknown as RuntimeStore

describe('terminal-less settled worker release and created-worktree cleanup', () => {
  let db: OrchestrationDb
  let dbOpen = false
  let runtime: OrcaRuntimeService
  let activeRunId: string
  let fixture: WorkerReleaseFixture

  function setup(): void {
    fixture = createWorkerReleaseFixture()
    ;({ db, runtime, activeRunId } = fixture)
    dbOpen = true
  }

  afterEach(() => {
    if (dbOpen) {
      dbOpen = false
      db.close()
    }
    vi.restoreAllMocks()
  })

  function createStartingLocalWorker(
    worktreeId: string,
    opts: { createdAt?: number; hostScope?: string; startOptions?: Record<string, unknown> } = {}
  ): { dispatchId: string; effects: unknown[] } {
    const task = db.createTask({ spec: `task for ${worktreeId}`, runId: activeRunId })
    const { dispatch } = db.createStartingWorkerDispatch({
      taskId: task.id,
      startOptions: opts.startOptions ?? {},
      creator: { kind: 'system' },
      maxDepth: 4
    })
    const effects = [
      {
        kind: 'worktree',
        action: 'created_child',
        id: worktreeId,
        ...(opts.createdAt !== undefined ? { createdAt: opts.createdAt } : {}),
        ...(opts.hostScope !== undefined ? { hostScope: opts.hostScope } : {})
      }
    ]
    db.recordWorkerStage({
      dispatchId: dispatch.id,
      stage: 'worktree_created',
      worktreeId,
      effects
    })
    return { dispatchId: dispatch.id, effects }
  }

  it('releases a local failed terminal-less worker and matches workspace cleanup even when git worktree add takes seconds', async () => {
    setup()
    const worktreeId = 'repo::/wt/failed-before-terminal'
    const dispatchCreatedMs = Date.parse('2026-10-01T00:00:00Z')
    const worktreeCreatedMs = dispatchCreatedMs + 5_000
    const { dispatchId } = createStartingLocalWorker(worktreeId, {
      createdAt: worktreeCreatedMs,
      hostScope: JSON.stringify({ kind: 'local', hostId: 'local' })
    })
    db.db
      .prepare('UPDATE worker_dispatches SET created_at = ? WHERE dispatch_id = ?')
      .run('2026-10-01 00:00:00', dispatchId)
    const configuredPaneKey = 'tab_cfg:cccccccc-cccc-4ccc-8ccc-cccccccccccc'
    vi.mocked(runtime.getTerminalPaneKey).mockImplementation((handle) =>
      handle === 'term_cfg' ? configuredPaneKey : null
    )
    bindWorkerTerminal(db, {
      dispatchId,
      terminalHandle: 'term_cfg',
      paneKey: configuredPaneKey,
      role: 'configured_tab'
    })
    db.failWorkerStart(dispatchId, 'terminal_create', 'spawn failed before terminal creation')

    expect(listWorkerCreatedWorktrees(db, [worktreeId]).get(worktreeId)).toEqual({
      workerStartedAt: worktreeCreatedMs,
      released: false
    })
    const lookupBefore = createWorkspaceCleanupReleasedWorkerLookup(stubStore, () => db, [
      worktreeId
    ])
    await expect(
      lookupBefore(stubWorktree(worktreeId, worktreeCreatedMs), [])
    ).resolves.toBeUndefined()

    await expect(
      fixture.call('orchestration.workerRelease', { dispatch: dispatchId })
    ).resolves.toEqual({ dispatchId, state: 'released', processAction: 'none', archive: null })
    expect(db.getWorkerDispatch(dispatchId)).toMatchObject({
      state: 'failed',
      stage: 'released',
      agent_terminal_handle: null
    })
    expect(runtime.closeTerminal).toHaveBeenCalledWith('term_cfg')
    expect(listWorkerCreatedWorktrees(db).get(worktreeId)).toEqual({
      workerStartedAt: worktreeCreatedMs,
      released: true
    })

    const lookupAfter = createWorkspaceCleanupReleasedWorkerLookup(stubStore, () => db, [
      worktreeId
    ])
    await expect(lookupAfter(stubWorktree(worktreeId, worktreeCreatedMs), [])).resolves.toEqual({
      coordinatorBranch: null
    })
    // A manual workspace created at the same path much later must never be mistaken for the worker's.
    await expect(
      lookupAfter(stubWorktree(worktreeId, worktreeCreatedMs + 3_600_000), [])
    ).resolves.toBeUndefined()

    // Historical pre-fix row without effect.createdAt falls back to dispatch_contexts.completed_at.
    const legacyWt = 'repo::/wt/pre-fix-historical'
    const { dispatchId: histId } = createStartingLocalWorker(legacyWt)
    db.db
      .prepare('UPDATE worker_dispatches SET created_at = ? WHERE dispatch_id = ?')
      .run('2026-10-01 00:00:00', histId)
    db.failWorkerStart(histId, 'terminal_create', 'historical failure')
    db.db
      .prepare('UPDATE dispatch_contexts SET completed_at = ? WHERE id = ?')
      .run('2026-10-01T00:00:06.000Z', histId)
    await fixture.call('orchestration.workerRelease', { dispatch: histId })
    const histLookup = createWorkspaceCleanupReleasedWorkerLookup(stubStore, () => db, [legacyWt])
    await expect(histLookup(stubWorktree(legacyWt, worktreeCreatedMs), [])).resolves.toEqual({
      coordinatorBranch: null
    })

    await expect(
      fixture.call('orchestration.workerRelease', { dispatch: dispatchId })
    ).resolves.toEqual({
      dispatchId,
      state: 'already_released',
      processAction: 'none',
      archive: null
    })
  })

  it('releases a failed pre-handover chat worker with a structured handle and no custody row', async () => {
    setup()
    const worktreeId = 'repo::/wt/failed-chat-worker'
    const { dispatchId, effects } = createStartingLocalWorker(worktreeId, {
      createdAt: 1_700_000_005_000
    })
    db.recordWorkerStage({
      dispatchId,
      stage: 'terminal_readying',
      worktreeId,
      terminalHandle: `${STRUCTURED_WORKER_HANDLE_PREFIX}failed_chat`,
      effects
    })
    db.failWorkerStart(dispatchId, 'setup_wait', 'setup hook exited 1')

    expect(listWorkerCreatedWorktrees(db, [worktreeId]).get(worktreeId)?.released).toBe(false)
    await expect(
      fixture.call('orchestration.workerRelease', { dispatch: dispatchId })
    ).resolves.toEqual({ dispatchId, state: 'released', processAction: 'none', archive: null })
    expect(db.getWorkerDispatch(dispatchId)).toMatchObject({
      state: 'failed',
      stage: 'released',
      agent_terminal_handle: null
    })
    expect(listWorkerCreatedWorktrees(db, [worktreeId]).get(worktreeId)?.released).toBe(true)
    await expect(
      fixture.call('orchestration.workerRelease', { dispatch: dispatchId })
    ).resolves.toMatchObject({ state: 'already_released', processAction: 'none', archive: null })
  })

  it('enforces multi-dispatch hold invariants for null-worktree terminals and non-creating terminal-less follow-ups', async () => {
    setup()

    // Released terminal-less creator + sibling owning an unreleased terminal with worktree_id NULL -> held.
    const heldWt = 'repo::/wt/sibling-null-wt-terminal'
    const { dispatchId: creatorId } = createStartingLocalWorker(heldWt, {
      createdAt: 1_700_000_005_000
    })
    db.failWorkerStart(creatorId, 'terminal_create', 'first failed')
    await fixture.call('orchestration.workerRelease', { dispatch: creatorId })
    expect(listWorkerCreatedWorktrees(db, [heldWt]).get(heldWt)?.released).toBe(true)

    const siblingTask = db.createTask({ spec: 'sibling', runId: activeRunId })
    const { dispatch: sibling } = db.createStartingWorkerDispatch({
      taskId: siblingTask.id,
      startOptions: { resolvedWorktreeId: heldWt },
      creator: { kind: 'system' },
      maxDepth: 4
    })
    db.recordWorkerStage({
      dispatchId: sibling.id,
      stage: 'terminal_readying',
      worktreeId: heldWt,
      terminalHandle: 'term_sib'
    })
    db.markWorkerDispatchReady(sibling.id)
    db.settleWorkerReport({
      taskId: siblingTask.id,
      dispatchId: sibling.id,
      outcome: 'succeeded',
      result: 'done'
    })
    db.db
      .prepare(
        `INSERT INTO worker_terminal_resources (
           id, origin_dispatch_id, owner_dispatch_id, worktree_id, terminal_handle,
           ownership_state, release_state
         ) VALUES ('res_sib_null_wt', ?, ?, NULL, 'term_sib', 'owned', 'retained')`
      )
      .run(sibling.id, sibling.id)
    expect(listWorkerCreatedWorktrees(db, [heldWt]).get(heldWt)?.released).toBe(false)

    // Released creator + failed terminal-less non-creating follow-up -> stays released: true (no regression vs main).
    const cleanWt = 'repo::/wt/non-creating-followup'
    const { dispatchId: origId } = createStartingLocalWorker(cleanWt, {
      createdAt: 1_700_000_005_000
    })
    db.failWorkerStart(origId, 'terminal_create', 'orig failed')
    await fixture.call('orchestration.workerRelease', { dispatch: origId })
    const followUpTask = db.createTask({ spec: 'follow-up', runId: activeRunId })
    const { dispatch: followUp } = db.createStartingWorkerDispatch({
      taskId: followUpTask.id,
      startOptions: { resolvedWorktreeId: cleanWt },
      creator: { kind: 'system' },
      maxDepth: 4
    })
    db.failWorkerStart(followUp.id, 'terminal_create', 'non-creating retry failed before terminal')
    expect(listWorkerCreatedWorktrees(db, [cleanWt]).get(cleanWt)?.released).toBe(true)
  })

  it('preserves fencing, liveness, abandon, and host-scope safety invariants', async () => {
    setup()

    // Active starting and start_unknown workers cannot be released.
    const { dispatchId: startingId } = createStartingLocalWorker('repo::/wt/still-starting')
    await expect(
      fixture.call('orchestration.workerRelease', { dispatch: startingId })
    ).rejects.toThrow(/only a settled worker can release/i)

    const { dispatchId: unknownId } = createStartingLocalWorker('repo::/wt/start-unknown')
    db.markWorkerStartUnknown(unknownId, 'dispatch_input', 'prompt delivery timed out')
    await expect(
      fixture.call('orchestration.workerRelease', { dispatch: unknownId })
    ).rejects.toThrow(/only a settled worker can release/i)

    // Abandoned worker with NULL handle stays retained (creation may still be in flight).
    const { dispatchId: abandonedId } = createStartingLocalWorker('repo::/wt/abandoned')
    db.abandonWorkerDispatch(abandonedId, 'epoch-1')
    await expect(
      fixture.call('orchestration.workerRelease', { dispatch: abandonedId })
    ).resolves.toMatchObject({ state: 'retained', reason: 'no_owned_resource' })

    // Legacy authority, orphaned created PTY, transferred custody, and unsupervised dispatch stay retained.
    const { dispatchId: legacyId } = createStartingLocalWorker('repo::/wt/legacy')
    db.db
      .prepare(
        `UPDATE dispatch_contexts SET assignee_handle = 'term_legacy',
         process_incarnation = 'pty-legacy:11111111-1111-4111-8111-111111111111' WHERE id = ?`
      )
      .run(legacyId)
    db.failWorkerStart(legacyId, 'agent_readiness', 'legacy failure')
    await expect(
      fixture.call('orchestration.workerRelease', { dispatch: legacyId })
    ).resolves.toMatchObject({ state: 'retained', reason: 'no_owned_resource' })

    const orphanWt = 'repo::/wt/orphan-pty'
    const { dispatchId: orphanId, effects: orphanEffects } = createStartingLocalWorker(orphanWt)
    db.recordWorkerStage({
      dispatchId: orphanId,
      stage: 'terminal_readying',
      worktreeId: orphanWt,
      terminalHandle: 'term_orphan',
      effects: orphanEffects
    })
    db.failWorkerStart(orphanId, 'agent_readiness', 'orphan pty failure')
    await expect(
      fixture.call('orchestration.workerRelease', { dispatch: orphanId })
    ).resolves.toMatchObject({ state: 'retained', reason: 'no_owned_resource' })

    const { dispatchId: priorId } = await fixture.startSettledWorker()
    const succTask = db.createTask({ spec: 'successor', runId: activeRunId })
    const { dispatch: succ } = db.createStartingWorkerDispatch({
      taskId: succTask.id,
      startOptions: { terminal: 'term_worker' },
      creator: { kind: 'system' },
      maxDepth: 4
    })
    const priorRes = db.getWorkerTerminalResourceByOwner(priorId)!
    db.transferWorkerTerminalResourceStatement({
      resourceId: priorRes.id,
      toDispatchId: succ.id,
      terminalHandle: priorRes.terminal_handle,
      paneKey: priorRes.pane_key!,
      processIncarnation: priorRes.process_incarnation!,
      hostScope: priorRes.host_scope
    })
    await expect(
      fixture.call('orchestration.workerRelease', { dispatch: priorId })
    ).resolves.toMatchObject({ state: 'retained', reason: 'ownership_transferred' })

    const unsupTask = db.createTask({ spec: 'unsupervised', runId: activeRunId })
    const unsup = db.createDispatchContext({
      taskId: unsupTask.id,
      assigneeHandle: 'term_manual',
      creator: { kind: 'system' },
      maxDepth: 4
    })
    db.completeDispatch(unsup.id)
    await expect(
      fixture.call('orchestration.workerRelease', { dispatch: unsup.id })
    ).resolves.toMatchObject({ state: 'retained', reason: 'no_owned_resource' })

    // SSH worktree effect and home-side federated projection must not claim local workspaces.
    const sshWt = 'repo::/wt/ssh-effect'
    const { dispatchId: sshId } = createStartingLocalWorker(sshWt, {
      createdAt: 1_700_000_005_000,
      hostScope: JSON.stringify({ kind: 'ssh', targetId: 'ssh-1' })
    })
    db.failWorkerStart(sshId, 'terminal_create', 'ssh terminal failed')
    expect(listWorkerCreatedWorktrees(db, [sshWt]).has(sshWt)).toBe(false)

    const fedWt = 'repo::/wt/federated-shadow'
    const { dispatchId: fedId } = createStartingLocalWorker(fedWt, { createdAt: 1_700_000_005_000 })
    db.db
      .prepare(
        `INSERT INTO federated_dispatches (
           dispatch_id, environment_id, environment_name, peer_fingerprint, protocol_version
         ) VALUES (?, 'env-1', 'Remote Mac', 'peer-1', 1)`
      )
      .run(fedId)
    db.failWorkerStart(fedId, 'remote_attach', 'remote failed')
    expect(listWorkerCreatedWorktrees(db, [fedWt]).has(fedWt)).toBe(false)
  })

  it('releases a terminal-less failed remote attachment on a paired server and exposes its worktree as released', async () => {
    setup()
    const dispatchId = 'ctx_remote_failed_1'
    const worktreeId = 'repo::/wt/remote-failed'
    const worktreeCreatedMs = 1_700_000_005_000
    db.createRemoteDispatchAttachment({
      runId: activeRunId,
      dispatchId,
      taskId: 'task_remote_1',
      homePeerFingerprint: 'peer_home',
      protocolVersion: 1,
      runtimeEpoch: 'epoch_remote',
      mutationReceipt: {
        callerFingerprint: 'peer_home',
        requestId: 'req_remote_1',
        method: 'orchestration.federationAttachStart',
        payloadHash: 'hash_1'
      }
    })
    db.recordRemoteAttachmentStage({
      dispatchId,
      stage: 'worktree_created',
      worktreeId,
      effects: [
        {
          kind: 'worktree',
          action: 'created_top_level',
          id: worktreeId,
          createdAt: worktreeCreatedMs,
          hostScope: JSON.stringify({ kind: 'local', hostId: 'local' })
        }
      ]
    })

    expect(() => db.requestRemoteAttachmentTerminalRelease(dispatchId)).toThrow(
      /only a settled worker can release/i
    )
    db.failRemoteAttachment(dispatchId, 'terminal_create', 'terminal launch failed', false)
    expect(listWorkerCreatedWorktrees(db, [worktreeId]).get(worktreeId)).toEqual({
      workerStartedAt: worktreeCreatedMs,
      released: false
    })
    expect(db.requestRemoteAttachmentTerminalRelease(dispatchId, 'recovery')).toEqual({
      disposition: 'retained',
      resource: null,
      reason: 'no_owned_resource'
    })

    const observation = { status: 'missing' as const, exact: false, terminal: null }
    await expect(
      releaseRemoteAttachment({
        runtime,
        attachment: db.getRemoteDispatchAttachment(dispatchId)!,
        observation
      })
    ).resolves.toEqual({ dispatchId, state: 'released', processAction: 'none', archive: null })
    expect(listWorkerCreatedWorktrees(db, [worktreeId]).get(worktreeId)).toEqual({
      workerStartedAt: worktreeCreatedMs,
      released: true
    })
    await expect(
      releaseRemoteAttachment({
        runtime,
        attachment: db.getRemoteDispatchAttachment(dispatchId)!,
        observation
      })
    ).resolves.toEqual({
      dispatchId,
      state: 'already_released',
      processAction: 'none',
      archive: null
    })

    // Orphan created PTY on remote attachment stays retained; pre-fix attachment falls back to created_at.
    const orphanDispatch = 'ctx_remote_orphan_pty'
    const orphanWt = 'repo::/wt/remote-orphan-pty'
    db.createRemoteDispatchAttachment({
      runId: activeRunId,
      dispatchId: orphanDispatch,
      taskId: 'task_remote_2',
      homePeerFingerprint: 'peer_home',
      protocolVersion: 1,
      runtimeEpoch: 'epoch_remote',
      mutationReceipt: {
        callerFingerprint: 'peer_home',
        requestId: 'req_remote_2',
        method: 'orchestration.federationAttachStart',
        payloadHash: 'hash_2'
      }
    })
    db.recordRemoteAttachmentStage({
      dispatchId: orphanDispatch,
      stage: 'terminal_readying',
      worktreeId: orphanWt,
      terminalHandle: 'term_remote_live',
      effects: [
        { kind: 'worktree', action: 'created_top_level', id: orphanWt },
        { kind: 'terminal', role: 'agent', action: 'created', id: 'term_remote_live' }
      ]
    })
    db.failRemoteAttachment(orphanDispatch, 'agent_readiness', 'timed out', false)
    await expect(
      releaseRemoteAttachment({
        runtime,
        attachment: db.getRemoteDispatchAttachment(orphanDispatch)!,
        observation
      })
    ).resolves.toMatchObject({ state: 'retained', reason: 'no_owned_resource' })
    expect(listWorkerCreatedWorktrees(db, [orphanWt]).get(orphanWt)).toEqual({
      workerStartedAt: dispatchCompletionEpoch(
        db.getRemoteDispatchAttachment(orphanDispatch)!.created_at
      ),
      released: false
    })
  })
})
