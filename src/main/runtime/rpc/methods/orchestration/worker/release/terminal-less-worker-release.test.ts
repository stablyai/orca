import { afterEach, describe, expect, it, vi } from 'vitest'
import { STRUCTURED_WORKER_HANDLE_PREFIX } from '../../../../../../../shared/orchestration/workers/structured-worker-handle'
import type { StructuredAgentSessionHost } from '../../../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { setStructuredAgentSessionHost } from '../../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../../../../../orca-runtime'
import { listWorkerCreatedWorktrees } from '../../../../../orchestration/db/worker-dispatch/worker-created-worktrees'
import { createWorkerWorktree } from '../start/placement/worker-worktree-creation'
import {
  createWorkerReleaseFixture,
  type WorkerReleaseFixture
} from './worker-release.test-fixture'

const LOCAL_SCOPE = JSON.stringify({ kind: 'local', hostId: 'local' })
const SSH_SCOPE = JSON.stringify({ kind: 'ssh', targetId: 'ssh-1' })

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

  function startDispatch(wt: string, startOptions: Record<string, unknown> = {}) {
    const task = db.tasks.createTask({ spec: wt, runId: activeRunId })
    const { dispatch } = db.workerStarts.createStartingWorkerDispatch({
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
    db.workerStages.recordWorkerStage({
      dispatchId,
      stage: 'worktree_created',
      worktreeId: wt,
      effects
    })
    return { dispatchId, effects }
  }

  it('requires confirmed structured session close before releasing a failed pre-handover chat worker', async () => {
    setup()
    const wt = 'repo::/wt/failed-chat-worker'
    const handle = `${STRUCTURED_WORKER_HANDLE_PREFIX}failed_chat`
    const sessionId = '11111111-2222-4333-8444-555555555555'
    const { dispatchId, effects } = startLocal(wt, 1_700_000_005_000)
    effects.push({ kind: 'terminal', role: 'agent', action: 'created', id: handle, sessionId })
    db.workerStages.recordWorkerStage({
      dispatchId,
      stage: 'terminal_readying',
      worktreeId: wt,
      terminalHandle: handle,
      effects
    })
    db.workerDispatches.failWorkerStart(dispatchId, 'setup_wait', 'setup hook exited 1')
    vi.spyOn(runtime.parts.chatHost, 'ensureStructuredAgentSessionHost').mockResolvedValue(
      undefined
    )

    await expectRetained(dispatchId, 'identity_unproven')
    expect(db.workerDispatches.getWorkerDispatch(dispatchId)).toMatchObject({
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
    expect(db.workerDispatches.getWorkerDispatch(dispatchId)).toMatchObject({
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
    db.workerDispatches.failWorkerStart(creatorId, 'terminal_create', 'first failed')
    await release(creatorId)
    expect(listWorkerCreatedWorktrees(db, [heldWt]).get(heldWt)?.released).toBe(true)

    const { taskId: sibTaskId, dispatchId: sibId } = startDispatch(heldWt, {
      resolvedWorktreeId: heldWt
    })
    db.workerStages.recordWorkerStage({
      dispatchId: sibId,
      stage: 'terminal_readying',
      worktreeId: heldWt,
      terminalHandle: 'term_sib'
    })
    db.workerDispatches.markWorkerDispatchReady(sibId)
    db.workerReports.settleWorkerReport({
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
    db.workerDispatches.failWorkerStart(origId, 'terminal_create', 'orig failed')
    await release(origId)
    const { dispatchId: fuId } = startDispatch(cleanWt, { resolvedWorktreeId: cleanWt })
    db.workerDispatches.failWorkerStart(fuId, 'terminal_create', 'non-creating retry failed')
    expect(worktreeOf(cleanWt)?.released).toBe(true)
  })

  it('preserves fencing, liveness, abandon, post-spawn PTY leak, and host-scope safety invariants', async () => {
    setup()
    const { dispatchId: startingId } = startLocal('repo::/wt/still-starting')
    await expect(release(startingId)).rejects.toThrow(/only a settled worker/i)

    const { dispatchId: unknownId } = startLocal('repo::/wt/start-unknown')
    db.workerDispatches.markWorkerStartUnknown(unknownId, 'dispatch_input', 'timed out')
    await expect(release(unknownId)).rejects.toThrow(/only a settled worker/i)

    const { dispatchId: abandonedId } = startLocal('repo::/wt/abandoned')
    db.workerAbandonment.abandonWorkerDispatch(abandonedId, 'epoch-1')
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
    vi.spyOn(runtime.parts.workspaceCreation, 'createManagedWorktree').mockImplementation(
      (args) => {
        args.onStartupTerminalCreated?.({
          handle: 'term_leaked_pty',
          worktreeId: 'repo::/wt/post-spawn-fail',
          title: 'agent'
        })
        return Promise.reject(new Error('pasteDraft failed after spawn'))
      }
    )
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
    db.workerDispatches.failWorkerStart(
      postSpawnId,
      'worktree_create',
      'pasteDraft failed after spawn'
    )
    expect(db.workerDispatches.getWorkerDispatch(postSpawnId)?.agent_terminal_handle).toBe(
      'term_leaked_pty'
    )
    await expectRetained(postSpawnId)

    const { dispatchId: legacyId } = startLocal('repo::/wt/legacy')
    db.db
      .prepare(
        "UPDATE dispatch_contexts SET assignee_handle = 'term_legacy', process_incarnation = 'pty:11111111-1111-4111-8111-111111111111' WHERE id = ?"
      )
      .run(legacyId)
    db.workerDispatches.failWorkerStart(legacyId, 'agent_readiness', 'legacy failure')
    await expectRetained(legacyId)

    const { dispatchId: priorId } = await fixture.startSettledWorker()
    const { dispatchId: succId } = startDispatch('successor', { terminal: 'term_worker' })
    const priorRes = db.workerTerminals.getWorkerTerminalResourceByOwner(priorId)!
    db.workerTerminals.transferWorkerTerminalResourceStatement({
      resourceId: priorRes.id,
      toDispatchId: succId,
      terminalHandle: priorRes.terminal_handle,
      paneKey: priorRes.pane_key!,
      processIncarnation: priorRes.process_incarnation!,
      hostScope: priorRes.host_scope
    })
    await expectRetained(priorId, 'ownership_transferred')

    const unsupTask = db.tasks.createTask({ spec: 'unsupervised', runId: activeRunId })
    const unsup = db.dispatches.createDispatchContext({
      taskId: unsupTask.id,
      assigneeHandle: 'term_manual',
      creator: { kind: 'system' },
      maxDepth: 4
    })
    db.dispatchCompletion.completeDispatch(unsup.id)
    await expectRetained(unsup.id)

    const sshWt = 'repo::/wt/ssh-effect'
    const { dispatchId: sshId } = startLocal(sshWt, 1_700_000_005_000, SSH_SCOPE)
    db.workerDispatches.failWorkerStart(sshId, 'terminal_create', 'ssh failed')
    expect(worktreeOf(sshWt)).toBeUndefined()

    const sharedWt = 'repo::/wt/shared-local-ssh'
    const { dispatchId: localId } = startLocal(sharedWt, 1_700_000_005_000, LOCAL_SCOPE)
    db.workerDispatches.failWorkerStart(localId, 'terminal_create', 'local failed')
    await release(localId)
    const { dispatchId: sshSharedId } = startLocal(sharedWt, 1_700_000_006_000, SSH_SCOPE)
    db.workerDispatches.failWorkerStart(sshSharedId, 'terminal_create', 'ssh failed')
    expect(worktreeOf(sharedWt)).toEqual({ workerStartedAt: 1_700_000_005_000, released: true })

    const fedWt = 'repo::/wt/federated-shadow'
    const { dispatchId: fedId } = startLocal(fedWt, 1_700_000_005_000)
    db.db
      .prepare(
        "INSERT INTO federated_dispatches (dispatch_id, environment_id, environment_name, peer_fingerprint, protocol_version) VALUES (?, 'env-1', 'Remote Mac', 'peer-1', 1)"
      )
      .run(fedId)
    db.workerDispatches.failWorkerStart(fedId, 'remote_attach', 'remote failed')
    expect(worktreeOf(fedWt)).toBeUndefined()
  })
})
