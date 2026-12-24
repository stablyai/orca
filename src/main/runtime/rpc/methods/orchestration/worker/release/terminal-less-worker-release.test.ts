import { afterEach, describe, expect, it, vi } from 'vitest'
import { STRUCTURED_WORKER_HANDLE_PREFIX } from '../../../../../../../shared/orchestration/workers/structured-worker-handle'
import type { Worktree } from '../../../../../../../shared/worktree/types'
import { createWorkspaceCleanupReleasedWorkerLookup } from '../../../../../../ipc/workspace-cleanup/workspace-cleanup-orchestration-workers'
import type { StructuredAgentSessionHost } from '../../../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { setStructuredAgentSessionHost } from '../../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { RuntimeStore } from '../../../../../construction/runtime-store-contract'
import type { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../../../../../orca-runtime'
import { dispatchCompletionEpoch } from '../../../../../orchestration/db/dispatch-context/dispatch-completion-epoch'
import { listWorkerCreatedWorktrees } from '../../../../../orchestration/db/worker-dispatch/worker-created-worktrees'
import { bindWorkerTerminal } from '../../../../../orchestration/db/worker-terminal/worker-bound-terminals'
import { releaseRemoteAttachment } from '../../../../../orchestration/legacy-remote/federated-worker-release-host'
import { createWorkerWorktree } from '../start/placement/worker-worktree-creation'
import {
  createWorkerReleaseFixture,
  type WorkerReleaseFixture
} from './worker-release.test-fixture'

const LOCAL_SCOPE = JSON.stringify({ kind: 'local', hostId: 'local' })
const SSH_SCOPE = JSON.stringify({ kind: 'ssh', targetId: 'ssh-1' })
const MISSING_OBS = { status: 'missing' as const, exact: false, terminal: null }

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
    setStructuredAgentSessionHost(null)
    if (dbOpen) {
      dbOpen = false
      db.close()
    }
    vi.restoreAllMocks()
  })

  const release = (dispatch: string) => fixture.call('orchestration.workerRelease', { dispatch })
  const expectRetained = (dispatch: string, reason = 'no_owned_resource') =>
    expect(release(dispatch)).resolves.toMatchObject({ state: 'retained', reason })
  const expectState = (
    actual: Promise<unknown>,
    dispatchId: string,
    state: 'released' | 'already_released'
  ) => expect(actual).resolves.toEqual({ dispatchId, state, processAction: 'none', archive: null })
  const worktreeOf = (wt: string) => listWorkerCreatedWorktrees(db, [wt]).get(wt)
  const cleanupLookup = (wt: string, createdAt: number) =>
    createWorkspaceCleanupReleasedWorkerLookup(stubStore, () => db, [wt])(
      stubWorktree(wt, createdAt),
      []
    )

  function startDispatch(wt: string, startOptions: Record<string, unknown> = {}) {
    const task = db.createTask({ spec: wt, runId: activeRunId })
    const { dispatch } = db.createStartingWorkerDispatch({
      taskId: task.id,
      startOptions,
      creator: { kind: 'system' },
      maxDepth: 4
    })
    return { taskId: task.id, dispatchId: dispatch.id }
  }

  function startLocal(wt: string, createdAt?: number, hostScope?: string) {
    const { dispatchId } = startDispatch(wt)
    const effects: unknown[] = [
      {
        kind: 'worktree',
        action: 'created_child',
        id: wt,
        ...(createdAt !== undefined ? { createdAt } : {}),
        ...(hostScope !== undefined ? { hostScope } : {})
      }
    ]
    db.recordWorkerStage({ dispatchId, stage: 'worktree_created', worktreeId: wt, effects })
    return { dispatchId, effects }
  }

  function startRemote(
    id: string,
    reqId: string,
    stage: string,
    wt: string,
    effects: unknown[],
    terminalHandle?: string
  ) {
    db.createRemoteDispatchAttachment({
      runId: activeRunId,
      dispatchId: id,
      taskId: `t_${reqId}`,
      homePeerFingerprint: 'peer_home',
      protocolVersion: 1,
      runtimeEpoch: 'epoch_remote',
      mutationReceipt: {
        callerFingerprint: 'peer_home',
        requestId: reqId,
        method: 'orchestration.federationAttachStart',
        payloadHash: `h_${reqId}`
      }
    })
    db.recordRemoteAttachmentStage({
      dispatchId: id,
      stage,
      worktreeId: wt,
      effects,
      ...(terminalHandle ? { terminalHandle } : {})
    })
  }

  async function checkHistorical(wt: string, completedAt: string, probeMs: number) {
    const { dispatchId } = startLocal(wt)
    db.db
      .prepare('UPDATE worker_dispatches SET created_at = ? WHERE dispatch_id = ?')
      .run('2026-10-01 00:00:00', dispatchId)
    db.failWorkerStart(dispatchId, 'terminal_create', 'historical failure')
    db.db
      .prepare('UPDATE dispatch_contexts SET completed_at = ? WHERE id = ?')
      .run(completedAt, dispatchId)
    await release(dispatchId)
    return cleanupLookup(wt, probeMs)
  }

  it('releases a local failed terminal-less worker and matches workspace cleanup across slow creation and historical rows', async () => {
    setup()
    const wt = 'repo::/wt/failed-before-terminal'
    const baseMs = Date.parse('2026-10-01T00:00:00Z')
    const wtMs = baseMs + 5_000
    const { dispatchId } = startLocal(wt, wtMs, LOCAL_SCOPE)
    db.db
      .prepare('UPDATE worker_dispatches SET created_at = ? WHERE dispatch_id = ?')
      .run('2026-10-01 00:00:00', dispatchId)
    const cfgPane = 'tab_cfg:cccccccc-cccc-4ccc-8ccc-cccccccccccc'
    vi.mocked(runtime.getTerminalPaneKey).mockImplementation((h) =>
      h === 'term_cfg' ? cfgPane : null
    )
    bindWorkerTerminal(db, {
      dispatchId,
      terminalHandle: 'term_cfg',
      paneKey: cfgPane,
      role: 'configured_tab'
    })
    db.failWorkerStart(dispatchId, 'terminal_create', 'spawn failed')

    expect(worktreeOf(wt)).toEqual({ workerStartedAt: wtMs, released: false })
    await expect(cleanupLookup(wt, wtMs)).resolves.toBeUndefined()
    await expectState(release(dispatchId), dispatchId, 'released')
    expect(db.getWorkerDispatch(dispatchId)).toMatchObject({
      state: 'failed',
      stage: 'released',
      agent_terminal_handle: null
    })
    expect(runtime.closeTerminal).toHaveBeenCalledWith('term_cfg')
    expect(listWorkerCreatedWorktrees(db).get(wt)).toEqual({
      workerStartedAt: wtMs,
      released: true
    })
    await expect(cleanupLookup(wt, wtMs)).resolves.toEqual({ coordinatorBranch: null })
    await expect(cleanupLookup(wt, wtMs + 3_600_000)).resolves.toBeUndefined()
    await expectState(release(dispatchId), dispatchId, 'already_released')

    await expect(
      checkHistorical('repo::/wt/pre-fix-fast', '2026-10-01T00:00:06.000Z', wtMs)
    ).resolves.toEqual({ coordinatorBranch: null })
    await expect(
      checkHistorical('repo::/wt/pre-fix-slow', '2026-10-01T00:10:00.000Z', baseMs + 5 * 60_000)
    ).resolves.toBeUndefined()
  })

  it('requires confirmed structured session close before releasing a failed pre-handover chat worker', async () => {
    setup()
    const wt = 'repo::/wt/failed-chat-worker'
    const handle = `${STRUCTURED_WORKER_HANDLE_PREFIX}failed_chat`
    const sessionId = '11111111-2222-4333-8444-555555555555'
    const { dispatchId, effects } = startLocal(wt, 1_700_000_005_000)
    effects.push({ kind: 'terminal', role: 'agent', action: 'created', id: handle, sessionId })
    db.recordWorkerStage({
      dispatchId,
      stage: 'terminal_readying',
      worktreeId: wt,
      terminalHandle: handle,
      effects
    })
    db.failWorkerStart(dispatchId, 'setup_wait', 'setup hook exited 1')
    vi.spyOn(runtime, 'ensureStructuredAgentSessionHost').mockResolvedValue(undefined)

    await expectRetained(dispatchId, 'identity_unproven')
    expect(db.getWorkerDispatch(dispatchId)).toMatchObject({
      stage: 'setup_wait',
      agent_terminal_handle: handle
    })

    let claimStatus: 'live' | 'released' = 'live'
    let closeShouldFail = true
    const mockHost = {
      hasSession: () => claimStatus === 'live',
      reads: { agentStarting: () => false, startWindingDown: () => false },
      close: vi.fn(() => {
        if (closeShouldFail) {
          return Promise.reject(new Error('child still alive'))
        }
        claimStatus = 'released'
        return Promise.resolve()
      }),
      deps: {
        store: {
          readOnly: false,
          getConversation: () => ({
            sessionId,
            neverStarted: false,
            location: { executionHostId: 'local', workspaceId: wt },
            ownerObservation: {
              claimStatus,
              deathEvidence: claimStatus === 'released' ? { kind: 'exited' } : null
            }
          }),
          getRecord: () => null,
          listConversations: () => [],
          isSessionUnreadable: () => false
        },
        logger: { warn: () => {}, info: () => {} },
        journalDatabase: {}
      }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test host supplies only the close and observation surface.
    setStructuredAgentSessionHost(mockHost as unknown as StructuredAgentSessionHost)

    await expectRetained(dispatchId, 'identity_unproven')
    expect(worktreeOf(wt)?.released).toBe(false)

    closeShouldFail = false
    await expectState(release(dispatchId), dispatchId, 'released')
    expect(db.getWorkerDispatch(dispatchId)).toMatchObject({
      state: 'failed',
      stage: 'released',
      agent_terminal_handle: null
    })
    expect(worktreeOf(wt)?.released).toBe(true)
    await expectState(release(dispatchId), dispatchId, 'already_released')
  })

  it('enforces multi-dispatch hold invariants for null-worktree terminals and non-creating terminal-less follow-ups', async () => {
    setup()
    const heldWt = 'repo::/wt/sibling-null-wt-terminal'
    const { dispatchId: creatorId } = startLocal(heldWt, 1_700_000_005_000)
    db.failWorkerStart(creatorId, 'terminal_create', 'first failed')
    await release(creatorId)
    expect(listWorkerCreatedWorktrees(db, [heldWt]).get(heldWt)?.released).toBe(true)

    const { taskId: sibTaskId, dispatchId: sibId } = startDispatch(heldWt, {
      resolvedWorktreeId: heldWt
    })
    db.recordWorkerStage({
      dispatchId: sibId,
      stage: 'terminal_readying',
      worktreeId: heldWt,
      terminalHandle: 'term_sib'
    })
    db.markWorkerDispatchReady(sibId)
    db.settleWorkerReport({
      taskId: sibTaskId,
      dispatchId: sibId,
      outcome: 'succeeded',
      result: 'done'
    })
    db.db
      .prepare(
        "INSERT INTO worker_terminal_resources (id, origin_dispatch_id, owner_dispatch_id, worktree_id, terminal_handle, ownership_state, release_state) VALUES ('res_sib_null_wt', ?, ?, NULL, 'term_sib', 'owned', 'retained')"
      )
      .run(sibId, sibId)
    expect(worktreeOf(heldWt)?.released).toBe(false)

    const cleanWt = 'repo::/wt/non-creating-followup'
    const { dispatchId: origId } = startLocal(cleanWt, 1_700_000_005_000)
    db.failWorkerStart(origId, 'terminal_create', 'orig failed')
    await release(origId)
    const { dispatchId: fuId } = startDispatch(cleanWt, { resolvedWorktreeId: cleanWt })
    db.failWorkerStart(fuId, 'terminal_create', 'non-creating retry failed')
    expect(worktreeOf(cleanWt)?.released).toBe(true)
  })

  it('preserves fencing, liveness, abandon, post-spawn PTY leak, and host-scope safety invariants', async () => {
    setup()
    const { dispatchId: startingId } = startLocal('repo::/wt/still-starting')
    await expect(release(startingId)).rejects.toThrow(/only a settled worker/i)

    const { dispatchId: unknownId } = startLocal('repo::/wt/start-unknown')
    db.markWorkerStartUnknown(unknownId, 'dispatch_input', 'timed out')
    await expect(release(unknownId)).rejects.toThrow(/only a settled worker/i)

    const { dispatchId: abandonedId } = startLocal('repo::/wt/abandoned')
    db.abandonWorkerDispatch(abandonedId, 'epoch-1')
    await expectRetained(abandonedId)

    // Post-spawn provisioning failure inside createManagedWorktree persists the spawned PTY handle so release stays retained.
    const { dispatchId: postSpawnId } = startDispatch('repo::/wt/post-spawn-fail')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: createWorkerWorktree reads only repo hookSettings and host fields.
    vi.spyOn(runtime, 'showRepo').mockResolvedValue({
      id: 'repo',
      path: '/repo',
      displayName: 'repo',
      badgeColor: '#000',
      addedAt: 0
    } as never)
    vi.spyOn(runtime, 'createManagedWorktree').mockImplementation((args) => {
      args.onStartupTerminalCreated?.({
        handle: 'term_leaked_pty',
        worktreeId: 'repo::/wt/post-spawn-fail',
        title: 'agent'
      })
      return Promise.reject(new Error('pasteDraft failed after spawn'))
    })
    await expect(
      createWorkerWorktree({
        runtime,
        db,
        dispatchId: postSpawnId,
        terminalTitle: 'agent',
        requestedWorktree: 'new-top-level',
        target: { repoSelector: 'repo' },
        params: { name: 'post-spawn-fail', from: 'term_coord' },
        agent: 'codex',
        withAgentTerminal: true,
        effects: []
      })
    ).rejects.toThrow(/pasteDraft failed/)
    db.failWorkerStart(postSpawnId, 'worktree_create', 'pasteDraft failed after spawn')
    expect(db.getWorkerDispatch(postSpawnId)?.agent_terminal_handle).toBe('term_leaked_pty')
    await expectRetained(postSpawnId)

    const { dispatchId: legacyId } = startLocal('repo::/wt/legacy')
    db.db
      .prepare(
        "UPDATE dispatch_contexts SET assignee_handle = 'term_legacy', process_incarnation = 'pty:11111111-1111-4111-8111-111111111111' WHERE id = ?"
      )
      .run(legacyId)
    db.failWorkerStart(legacyId, 'agent_readiness', 'legacy failure')
    await expectRetained(legacyId)

    const { dispatchId: priorId } = await fixture.startSettledWorker()
    const { dispatchId: succId } = startDispatch('successor', { terminal: 'term_worker' })
    const priorRes = db.getWorkerTerminalResourceByOwner(priorId)!
    db.transferWorkerTerminalResourceStatement({
      resourceId: priorRes.id,
      toDispatchId: succId,
      terminalHandle: priorRes.terminal_handle,
      paneKey: priorRes.pane_key!,
      processIncarnation: priorRes.process_incarnation!,
      hostScope: priorRes.host_scope
    })
    await expectRetained(priorId, 'ownership_transferred')

    const unsupTask = db.createTask({ spec: 'unsupervised', runId: activeRunId })
    const unsup = db.createDispatchContext({
      taskId: unsupTask.id,
      assigneeHandle: 'term_manual',
      creator: { kind: 'system' },
      maxDepth: 4
    })
    db.completeDispatch(unsup.id)
    await expectRetained(unsup.id)

    const sshWt = 'repo::/wt/ssh-effect'
    const { dispatchId: sshId } = startLocal(sshWt, 1_700_000_005_000, SSH_SCOPE)
    db.failWorkerStart(sshId, 'terminal_create', 'ssh failed')
    expect(worktreeOf(sshWt)).toBeUndefined()

    const sharedWt = 'repo::/wt/shared-local-ssh'
    const { dispatchId: localId } = startLocal(sharedWt, 1_700_000_005_000, LOCAL_SCOPE)
    db.failWorkerStart(localId, 'terminal_create', 'local failed')
    await release(localId)
    const { dispatchId: sshSharedId } = startLocal(sharedWt, 1_700_000_006_000, SSH_SCOPE)
    db.failWorkerStart(sshSharedId, 'terminal_create', 'ssh failed')
    expect(worktreeOf(sharedWt)).toEqual({ workerStartedAt: 1_700_000_005_000, released: true })

    const fedWt = 'repo::/wt/federated-shadow'
    const { dispatchId: fedId } = startLocal(fedWt, 1_700_000_005_000)
    db.db
      .prepare(
        "INSERT INTO federated_dispatches (dispatch_id, environment_id, environment_name, peer_fingerprint, protocol_version) VALUES (?, 'env-1', 'Remote Mac', 'peer-1', 1)"
      )
      .run(fedId)
    db.failWorkerStart(fedId, 'remote_attach', 'remote failed')
    expect(worktreeOf(fedWt)).toBeUndefined()
  })

  it('releases a terminal-less failed remote attachment on a paired server and exposes its worktree as released', async () => {
    setup()
    const id = 'ctx_remote_failed_1'
    const wt = 'repo::/wt/remote-failed'
    const wtMs = 1_700_000_005_000
    startRemote(id, 'req_1', 'worktree_created', wt, [
      {
        kind: 'worktree',
        action: 'created_top_level',
        id: wt,
        createdAt: wtMs,
        hostScope: LOCAL_SCOPE
      }
    ])

    expect(() => db.requestRemoteAttachmentTerminalRelease(id)).toThrow(/only a settled worker/i)
    db.failRemoteAttachment(id, 'terminal_create', 'launch failed', false)
    expect(worktreeOf(wt)).toEqual({ workerStartedAt: wtMs, released: false })
    expect(db.requestRemoteAttachmentTerminalRelease(id, 'recovery')).toEqual({
      disposition: 'retained',
      resource: null,
      reason: 'no_owned_resource'
    })

    const releaseRemote = (dispatchId: string) =>
      releaseRemoteAttachment({
        runtime,
        attachment: db.getRemoteDispatchAttachment(dispatchId)!,
        observation: MISSING_OBS
      })
    await expectState(releaseRemote(id), id, 'released')
    expect(worktreeOf(wt)).toEqual({ workerStartedAt: wtMs, released: true })
    await expectState(releaseRemote(id), id, 'already_released')

    const orphanId = 'ctx_remote_orphan_pty'
    const orphanWt = 'repo::/wt/remote-orphan-pty'
    startRemote(
      orphanId,
      'req_2',
      'terminal_readying',
      orphanWt,
      [
        { kind: 'worktree', action: 'created_top_level', id: orphanWt },
        { kind: 'terminal', role: 'agent', action: 'created', id: 'term_remote_live' }
      ],
      'term_remote_live'
    )
    db.failRemoteAttachment(orphanId, 'agent_readiness', 'timed out', false)
    await expect(releaseRemote(orphanId)).resolves.toMatchObject({
      state: 'retained',
      reason: 'no_owned_resource'
    })
    expect(worktreeOf(orphanWt)).toEqual({
      workerStartedAt: dispatchCompletionEpoch(
        db.getRemoteDispatchAttachment(orphanId)!.created_at
      ),
      released: false
    })
  })
})
