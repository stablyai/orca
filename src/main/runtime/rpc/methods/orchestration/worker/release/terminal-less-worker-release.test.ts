import { afterEach, describe, expect, it, vi } from 'vitest'
import { STRUCTURED_WORKER_HANDLE_PREFIX } from '../../../../../../../shared/orchestration/workers/structured-worker-handle'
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
    startOptions: Record<string, unknown> = {}
  ): { dispatchId: string; effects: unknown[] } {
    const task = db.createTask({ spec: `task for ${worktreeId}`, runId: activeRunId })
    const { dispatch } = db.createStartingWorkerDispatch({
      taskId: task.id,
      startOptions,
      creator: { kind: 'system' },
      maxDepth: 4
    })
    const effects = [{ kind: 'worktree', action: 'created_child', id: worktreeId }]
    db.recordWorkerStage({
      dispatchId: dispatch.id,
      stage: 'worktree_created',
      worktreeId,
      effects
    })
    return { dispatchId: dispatch.id, effects }
  }

  it('releases a local failed worker that never got a terminal, idempotently, and marks its created worktree released', async () => {
    setup()
    const worktreeId = 'repo::/wt/failed-before-terminal'
    const { dispatchId } = createStartingLocalWorker(worktreeId)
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

    const expectedStartedAt = dispatchCompletionEpoch(db.getWorkerDispatch(dispatchId)!.created_at)
    expect(expectedStartedAt).not.toBeNull()
    expect(listWorkerCreatedWorktrees(db).get(worktreeId)).toEqual({
      workerStartedAt: expectedStartedAt,
      released: false
    })
    expect(listWorkerCreatedWorktrees(db, [worktreeId]).get(worktreeId)).toEqual({
      workerStartedAt: expectedStartedAt,
      released: false
    })

    await expect(
      fixture.call('orchestration.workerRelease', { dispatch: dispatchId })
    ).resolves.toEqual({
      dispatchId,
      state: 'released',
      processAction: 'none',
      archive: null
    })
    expect(db.getWorkerDispatch(dispatchId)).toMatchObject({
      state: 'failed',
      stage: 'released',
      agent_terminal_handle: null
    })
    expect(runtime.closeTerminal).toHaveBeenCalledWith('term_cfg')
    expect(listWorkerCreatedWorktrees(db).get(worktreeId)).toEqual({
      workerStartedAt: expectedStartedAt,
      released: true
    })
    expect(listWorkerCreatedWorktrees(db, [worktreeId]).get(worktreeId)).toEqual({
      workerStartedAt: expectedStartedAt,
      released: true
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

  it('releases a failed pre-handover chat worker with a structured handle and no terminal resource row', async () => {
    setup()
    const worktreeId = 'repo::/wt/failed-chat-worker'
    const { dispatchId, effects } = createStartingLocalWorker(worktreeId)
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
    ).resolves.toEqual({
      dispatchId,
      state: 'released',
      processAction: 'none',
      archive: null
    })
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

  it('preserves fencing and liveness safety invariants for active, legacy, orphaned, transferred, unsupervised, and remote-scoped workers', async () => {
    setup()

    // Active / in-flight starting and start_unknown workers cannot be released.
    const startingWt = 'repo::/wt/still-starting'
    const { dispatchId: startingId } = createStartingLocalWorker(startingWt)
    await expect(
      fixture.call('orchestration.workerRelease', { dispatch: startingId })
    ).rejects.toThrow(/only a settled worker can release/i)
    expect(listWorkerCreatedWorktrees(db, [startingWt]).get(startingWt)?.released).toBe(false)

    const unknownWt = 'repo::/wt/start-unknown'
    const { dispatchId: unknownId } = createStartingLocalWorker(unknownWt)
    db.markWorkerStartUnknown(unknownId, 'dispatch_input', 'prompt delivery timed out')
    await expect(
      fixture.call('orchestration.workerRelease', { dispatch: unknownId })
    ).rejects.toThrow(/only a settled worker can release/i)
    expect(listWorkerCreatedWorktrees(db, [unknownWt]).get(unknownWt)?.released).toBe(false)

    // Legacy settled worker with bound dispatch authority but no custody row stays retained.
    const legacyWt = 'repo::/wt/legacy-authority'
    const { dispatchId: legacyId } = createStartingLocalWorker(legacyWt)
    db.db
      .prepare(
        `UPDATE dispatch_contexts
            SET assignee_handle = 'term_legacy', process_incarnation = 'pty-legacy:11111111-1111-4111-8111-111111111111'
          WHERE id = ?`
      )
      .run(legacyId)
    db.failWorkerStart(legacyId, 'agent_readiness', 'legacy failure')
    await expect(
      fixture.call('orchestration.workerRelease', { dispatch: legacyId })
    ).resolves.toMatchObject({ state: 'retained', reason: 'no_owned_resource' })
    expect(db.getWorkerDispatch(legacyId)?.stage).not.toBe('released')

    // Orphaned non-structured, non-reused PTY handle without custody stays retained.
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
    expect(listWorkerCreatedWorktrees(db, [orphanWt]).get(orphanWt)?.released).toBe(false)

    // Settled worker that transferred its terminal to a successor stays retained/ownership_transferred.
    const { dispatchId: priorId } = await fixture.startSettledWorker()
    const successorTask = db.createTask({ spec: 'successor', runId: activeRunId })
    const { dispatch: successorDispatch } = db.createStartingWorkerDispatch({
      taskId: successorTask.id,
      startOptions: { terminal: 'term_worker' },
      creator: { kind: 'system' },
      maxDepth: 4
    })
    const priorResource = db.getWorkerTerminalResourceByOwner(priorId)!
    db.transferWorkerTerminalResourceStatement({
      resourceId: priorResource.id,
      toDispatchId: successorDispatch.id,
      terminalHandle: priorResource.terminal_handle,
      paneKey: priorResource.pane_key!,
      processIncarnation: priorResource.process_incarnation!,
      hostScope: priorResource.host_scope
    })
    await expect(
      fixture.call('orchestration.workerRelease', { dispatch: priorId })
    ).resolves.toMatchObject({ state: 'retained', reason: 'ownership_transferred' })
    expect(db.getWorkerDispatch(priorId)?.stage).not.toBe('released')

    // Unsupervised settled dispatch (no worker_dispatches row) stays retained/no_owned_resource.
    const unsupervisedTask = db.createTask({ spec: 'unsupervised', runId: activeRunId })
    const unsupervisedDispatch = db.createDispatchContext({
      taskId: unsupervisedTask.id,
      assigneeHandle: 'term_manual',
      creator: { kind: 'system' },
      maxDepth: 4
    })
    db.completeDispatch(unsupervisedDispatch.id)
    await expect(
      fixture.call('orchestration.workerRelease', { dispatch: unsupervisedDispatch.id })
    ).resolves.toMatchObject({ state: 'retained', reason: 'no_owned_resource' })

    // Remote-scoped SSH terminal and home-side federated projection must not claim local worktrees.
    const sshWt = 'repo::/wt/ssh-shadow'
    const { dispatchId: sshId } = createStartingLocalWorker(sshWt)
    db.failWorkerStart(sshId, 'agent_readiness', 'ssh failed')
    db.db
      .prepare(
        `INSERT INTO worker_terminal_resources (
           id, origin_dispatch_id, owner_dispatch_id, worktree_id, terminal_handle,
           host_scope, ownership_state, release_state
         ) VALUES ('res_ssh', ?, ?, ?, 'term_ssh', '{"kind":"remote","connectionId":"ssh-1"}', 'released', 'released')`
      )
      .run(sshId, sshId, sshWt)
    expect(listWorkerCreatedWorktrees(db, [sshWt]).has(sshWt)).toBe(false)

    const fedWt = 'repo::/wt/federated-shadow'
    const { dispatchId: fedId } = createStartingLocalWorker(fedWt)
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
    const effects = [{ kind: 'worktree', action: 'created_top_level', id: worktreeId }]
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
      stage: 'worktree_creating',
      worktreeId,
      effects
    })

    // Still starting: refused.
    expect(() => db.requestRemoteAttachmentTerminalRelease(dispatchId)).toThrow(
      /only a settled worker can release/i
    )
    expect(listWorkerCreatedWorktrees(db, [worktreeId]).get(worktreeId)?.released).toBe(false)

    db.failRemoteAttachment(dispatchId, 'terminal_create', 'terminal launch failed', false)
    const expectedStartedAt = dispatchCompletionEpoch(
      db.getRemoteDispatchAttachment(dispatchId)!.created_at
    )
    expect(expectedStartedAt).not.toBeNull()
    expect(listWorkerCreatedWorktrees(db, [worktreeId]).get(worktreeId)).toEqual({
      workerStartedAt: expectedStartedAt,
      released: false
    })

    // Recovery mode must not invent release intent for a terminal-less attachment.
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
    ).resolves.toEqual({
      dispatchId,
      state: 'released',
      processAction: 'none',
      archive: null
    })
    expect(db.getRemoteDispatchAttachment(dispatchId)).toMatchObject({
      state: 'failed',
      stage: 'released',
      terminal_handle: null
    })
    expect(listWorkerCreatedWorktrees(db, [worktreeId]).get(worktreeId)).toEqual({
      workerStartedAt: expectedStartedAt,
      released: true
    })
    expect(listWorkerCreatedWorktrees(db).get(worktreeId)).toEqual({
      workerStartedAt: expectedStartedAt,
      released: true
    })

    // Repeated release is idempotent.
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

    // Remote attachment that created an untracked PTY handle stays retained (never falsely marked exited).
    const createdPtyDispatch = 'ctx_remote_orphan_pty'
    const orphanWt = 'repo::/wt/remote-orphan-pty'
    db.createRemoteDispatchAttachment({
      runId: activeRunId,
      dispatchId: createdPtyDispatch,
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
      dispatchId: createdPtyDispatch,
      stage: 'terminal_readying',
      worktreeId: orphanWt,
      terminalHandle: 'term_remote_live',
      effects: [
        { kind: 'worktree', action: 'created_top_level', id: orphanWt },
        { kind: 'terminal', role: 'agent', action: 'created', id: 'term_remote_live' }
      ]
    })
    db.failRemoteAttachment(createdPtyDispatch, 'agent_readiness', 'timed out', false)
    await expect(
      releaseRemoteAttachment({
        runtime,
        attachment: db.getRemoteDispatchAttachment(createdPtyDispatch)!,
        observation
      })
    ).resolves.toMatchObject({ state: 'retained', reason: 'no_owned_resource' })
    expect(listWorkerCreatedWorktrees(db, [orphanWt]).get(orphanWt)?.released).toBe(false)
  })
})
