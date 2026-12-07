import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import Database from '../../../../../sqlite/sync-database'
import { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import {
  getRemoteDispatch,
  type RemoteDispatchRow
} from '../../../../orchestration/db/remote-owned/remote-dispatch-records'
import { importRemoteOwnedItem } from '../../../../orchestration/db/remote-owned/remote-owned-import'
import {
  recordRemoteStart,
  reserveRemotePlacement
} from '../../../../orchestration/db/remote-owned/remote-placements'
import {
  openRemoteRunLink,
  remoteServerPin
} from '../../../../orchestration/db/remote-owned/remote-run-links'
import { answeredWorktreeInstanceId } from '../../../../orchestration/federation/remote-owned/remote-owned-answers'
import { remoteWorkerShow } from '../../../../orchestration/federation/remote-owned/remote-owned-reads'
import { routeRemoteOwnedCall } from '../../../../orchestration/federation/remote-owned/remote-owned-route'
import { showFederatedWorker } from '../../../../orchestration/legacy-remote-home/federated-worker-show'
import { WORKTREE_SHOW_METHOD } from '../../workspaces/worktree-show-method'
import { eraseRpcMethods, isStreamingMethod, type RpcContext } from '../../../core'
import { ORCHESTRATION_METHODS } from '../orchestration'
import { startWorker } from './worker-start-method'
import {
  createWorkerReleaseFixture,
  isStartReceipt,
  type WorkerReleaseFixture
} from './release/worker-release.test-fixture'

const ORIGINAL_INSTANCE_ID = '11111111-1111-4111-8111-111111111111'
const RECREATED_INSTANCE_ID = '22222222-2222-4222-8222-222222222222'
const REMOTE_INSTANCE_ID = '33333333-3333-4333-8333-333333333333'
const FEDERATED_INSTANCE_ID = '44444444-4444-4444-8444-444444444444'
const CHILD_WORKTREE_ID = 'repo-1::/workspaces/orca/child-checkout'

function callOrchestrationMethod(
  name: string,
  params: Record<string, unknown>,
  ctx: RpcContext
): Promise<unknown> {
  const method = eraseRpcMethods(ORCHESTRATION_METHODS).find((entry) => entry.name === name)
  if (!method || isStreamingMethod(method)) {
    throw new Error(`Expected plain orchestration method ${name}`)
  }
  const parsed = method.params ? method.params.parse(params) : params
  return Promise.resolve(method.handler(parsed, ctx))
}

describe('stable worktree instance ID across worker-show and worktree.show (#59603)', () => {
  const tempDirs: string[] = []
  const fixtures: WorkerReleaseFixture[] = []

  afterEach(() => {
    vi.restoreAllMocks()
    for (const fixture of fixtures.splice(0)) {
      fixture.db.close()
    }
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('persists worktreeInstanceId at worker-start and never lazily resolves after checkout recreation', async () => {
    const fixture = createWorkerReleaseFixture()
    fixtures.push(fixture)
    const { runtime, db, activeRunId } = fixture
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: local RPC handlers read runtime from RpcContext.
    const ctx = { runtime } as unknown as RpcContext
    let liveInstanceId = ORIGINAL_INSTANCE_ID

    vi.spyOn(runtime, 'showRepo').mockResolvedValue(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: worktree creation reads only repo id/path/setup fields.
      { id: 'repo-1', path: '/workspaces/orca', displayName: 'orca' } as never
    )
    vi.spyOn(runtime, 'showManagedWorktree').mockImplementation(async (selector) => {
      if (selector === 'id:repo::worktree') {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: parent lookup reads only id and repoId.
        return { id: 'repo::worktree', repoId: 'repo-1', instanceId: 'parent-inst' } as never
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: worktree.show returns the current checkout record.
      return {
        id: CHILD_WORKTREE_ID,
        repoId: 'repo-1',
        path: '/workspaces/orca/child-checkout',
        branch: 'feat-child',
        instanceId: liveInstanceId
      } as never
    })
    vi.spyOn(runtime, 'listManagedWorktrees').mockResolvedValue({
      worktrees: [],
      totalCount: 0,
      truncated: false
    })
    vi.spyOn(runtime, 'listRetiredWorktreeNames').mockResolvedValue({
      retiredNamesByRepo: {},
      retiredNameTiersByRepo: {}
    })
    vi.spyOn(runtime, 'createManagedWorktree').mockResolvedValue(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: worker creation reads worktree id, instanceId, displayName, and startupTerminal.
      {
        worktree: {
          id: CHILD_WORKTREE_ID,
          repoId: 'repo-1',
          displayName: 'child-checkout',
          instanceId: ORIGINAL_INSTANCE_ID
        },
        startupTerminal: { handle: 'term_worker', worktreeId: CHILD_WORKTREE_ID }
      } as never
    )
    vi.spyOn(runtime, 'listTerminals').mockResolvedValue(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: worker creation inspects listed terminals by handle.
      { terminals: [{ handle: 'term_worker', title: 'worker' }] } as never
    )
    vi.spyOn(runtime, 'readBotWorkspacePlace').mockReturnValue(null)

    const started = await startWorker(
      {
        from: 'term_coord',
        run: activeRunId,
        spec: 'Run guarded work in new-child',
        worktree: 'new-child',
        agent: 'codex'
      },
      ctx
    )
    if (!isStartReceipt(started)) {
      throw new Error(`Expected worker start receipt, got ${JSON.stringify(started)}`)
    }
    expect(db.getWorkerDispatch(started.dispatchId)?.worktree_instance_id).toBe(
      ORIGINAL_INSTANCE_ID
    )
    expect(answeredWorktreeInstanceId(started)).toBe(ORIGINAL_INSTANCE_ID)

    const beforeRecreateWorktree = await WORKTREE_SHOW_METHOD.handler(
      { worktree: `id:${CHILD_WORKTREE_ID}` },
      ctx
    )
    expect(beforeRecreateWorktree.worktree.instanceId).toBe(ORIGINAL_INSTANCE_ID)

    // Remove and recreate a different checkout at the exact same worktree id / path.
    liveInstanceId = RECREATED_INSTANCE_ID
    const afterRecreateWorktree = await WORKTREE_SHOW_METHOD.handler(
      { worktree: `id:${CHILD_WORKTREE_ID}` },
      ctx
    )
    expect(afterRecreateWorktree.worktree.instanceId).toBe(RECREATED_INSTANCE_ID)

    const shown = await callOrchestrationMethod(
      'orchestration.workerShow',
      { dispatch: started.dispatchId },
      ctx
    )
    expect(shown).toMatchObject({
      worker: {
        worktreeId: CHILD_WORKTREE_ID,
        worktreeInstanceId: ORIGINAL_INSTANCE_ID
      },
      projection: {
        workspace: {
          id: CHILD_WORKTREE_ID,
          instanceId: ORIGINAL_INSTANCE_ID
        }
      }
    })
  })

  it('persists worktreeInstanceId for existing-worktree worker-start and rejects recreated twins', async () => {
    const fixture = createWorkerReleaseFixture()
    fixtures.push(fixture)
    const { runtime, db, activeRunId } = fixture
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: local RPC handlers read runtime from RpcContext.
    const ctx = { runtime } as unknown as RpcContext
    let liveInstanceId = ORIGINAL_INSTANCE_ID
    vi.spyOn(runtime, 'showManagedTerminalWorkspace').mockImplementation(
      async () =>
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: existing placement reads id, repoId, instanceId.
        ({
          id: 'repo::worktree',
          repoId: 'repo-1',
          instanceId: liveInstanceId
        }) as never
    )
    const started = await startWorker(
      {
        from: 'term_coord',
        run: activeRunId,
        spec: 'Reuse existing checkout',
        worktree: 'id:repo::worktree',
        agent: 'codex'
      },
      ctx
    )
    if (!isStartReceipt(started)) {
      throw new Error(`Expected worker start receipt, got ${JSON.stringify(started)}`)
    }
    liveInstanceId = RECREATED_INSTANCE_ID

    expect(db.getWorkerDispatch(started.dispatchId)?.worktree_instance_id).toBe(
      ORIGINAL_INSTANCE_ID
    )
    const shown = await callOrchestrationMethod(
      'orchestration.workerShow',
      { dispatch: started.dispatchId },
      ctx
    )
    expect(shown).toMatchObject({
      worker: {
        worktreeId: 'repo::worktree',
        worktreeInstanceId: ORIGINAL_INSTANCE_ID
      }
    })
  })

  it('exposes worktreeInstanceId for paired-remote server-owned workers and preserves null for older servers', async () => {
    const fixture = createWorkerReleaseFixture()
    fixtures.push(fixture)
    const { runtime, db, activeRunId } = fixture
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: local RPC handlers read runtime from RpcContext.
    const ctx = { runtime } as unknown as RpcContext
    const server = {
      environmentId: 'env_arm64',
      name: 'linux-arm64',
      peerFingerprint: 'fp_server',
      homePeerFingerprint: 'fp_home',
      pairingRevision: 1
    }
    vi.spyOn(runtime, 'resolveOrchestrationWorkerServer').mockResolvedValue(server)
    const link = openRemoteRunLink(db, activeRunId, server)
    reserveRemotePlacement(db, {
      link,
      taskId: 'task_remote_new',
      requestKey: 'req_new',
      create: { spec: 'New server worker' },
      creator: { kind: 'system' }
    })
    recordRemoteStart(db, {
      conversationId: link.conversation_id,
      taskId: 'task_remote_new',
      dispatchId: 'ctx_remote_new',
      requestKey: 'req_new',
      peerRunId: 'run_peer',
      worktreeId: CHILD_WORKTREE_ID,
      worktreeInstanceId: REMOTE_INSTANCE_ID
    })

    const workerShowMethod = eraseRpcMethods(ORCHESTRATION_METHODS).find(
      (entry) => entry.name === 'orchestration.workerShow'
    )
    if (!workerShowMethod || isStreamingMethod(workerShowMethod)) {
      throw new Error('Expected plain orchestration.workerShow method')
    }
    const routed = await routeRemoteOwnedCall(
      runtime,
      workerShowMethod,
      {
        id: 'req-show',
        authToken: '',
        method: 'orchestration.workerShow',
        params: { dispatch: 'ctx_remote_new' }
      },
      { dispatch: 'ctx_remote_new' },
      ctx
    )
    expect(routed).toMatchObject({
      handled: true,
      result: {
        worker: {
          worktreeId: CHILD_WORKTREE_ID,
          worktreeInstanceId: REMOTE_INSTANCE_ID
        }
      }
    })

    // Queue state item from an older server omits worktreeInstanceId: stays null, never fabricated.
    reserveRemotePlacement(db, {
      link,
      taskId: 'task_remote_old',
      requestKey: 'req_old',
      create: { spec: 'Older server worker' },
      creator: { kind: 'system' }
    })
    importRemoteOwnedItem(db, remoteServerPin(server), {
      conversationId: link.conversation_id,
      sequence: 1,
      messageId: 'state_1',
      kind: 'worker_state',
      payload: JSON.stringify({
        v: 1,
        id: 'state_1',
        homeRunId: activeRunId,
        peerRunId: 'run_peer',
        dispatch: {
          id: 'ctx_remote_old',
          taskId: 'task_remote_old',
          status: 'dispatched',
          workerState: 'ready',
          lastFailure: null,
          agent: 'codex',
          worktreeId: CHILD_WORKTREE_ID
        },
        task: { status: 'dispatched', result: null },
        correctedUnobservedPrompt: false,
        removed: null
      })
    })
    const olderRecord = getRemoteDispatch(db, 'ctx_remote_old') as RemoteDispatchRow
    expect(olderRecord.worktree_instance_id).toBeNull()
    await expect(remoteWorkerShow(runtime, olderRecord)).resolves.toMatchObject({
      worker: {
        worktreeId: CHILD_WORKTREE_ID,
        worktreeInstanceId: null
      }
    })

    // Newer server worker_state item populates worktree_instance_id via importRemoteOwnedItem.
    importRemoteOwnedItem(db, remoteServerPin(server), {
      conversationId: link.conversation_id,
      sequence: 2,
      messageId: 'state_2',
      kind: 'worker_state',
      payload: JSON.stringify({
        v: 1,
        id: 'state_2',
        homeRunId: activeRunId,
        peerRunId: 'run_peer',
        dispatch: {
          id: 'ctx_remote_queued',
          taskId: 'task_remote_old',
          status: 'dispatched',
          workerState: 'ready',
          lastFailure: null,
          agent: 'codex',
          worktreeId: CHILD_WORKTREE_ID,
          worktreeInstanceId: REMOTE_INSTANCE_ID
        },
        task: { status: 'dispatched', result: null },
        correctedUnobservedPrompt: false,
        removed: null
      })
    })
    expect(getRemoteDispatch(db, 'ctx_remote_queued')?.worktree_instance_id).toBe(
      REMOTE_INSTANCE_ID
    )
  })

  it('reconciles worktreeInstanceId for legacy federated workers and keeps null when older servers omit it', async () => {
    const fixture = createWorkerReleaseFixture()
    fixtures.push(fixture)
    const { runtime, db, activeRunId } = fixture
    const server = {
      environmentId: 'env_fed',
      name: 'fed-box',
      peerFingerprint: 'fp_fed',
      homePeerFingerprint: 'fp_home',
      pairingRevision: 1
    }
    vi.spyOn(runtime, 'resolveOrchestrationWorkerServer').mockResolvedValue(server)
    vi.spyOn(runtime, 'ensureOrchestrationFederationRelay').mockImplementation(() => {})

    const makeFederated = () => {
      const task = db.createTask({ runId: activeRunId, spec: 'Federated task' })
      const started = db.createStartingWorkerDispatch({
        creator: { kind: 'system' },
        maxDepth: 10,
        taskId: task.id,
        startOptions: { agent: 'codex' },
        federation: {
          environmentId: server.environmentId,
          environmentName: server.name,
          peerFingerprint: server.peerFingerprint,
          protocolVersion: 3
        }
      })
      return {
        dispatch: started.dispatch,
        federated: db.getFederatedDispatch(started.dispatch.id)!
      }
    }

    const modern = makeFederated()
    vi.spyOn(runtime, 'callOrchestrationWorkerServer').mockResolvedValueOnce({
      runtimeEpoch: 'epoch-fed-1',
      attachment: {
        state: 'ready',
        stage: 'input_accepted',
        last_error: null,
        worktree_id: CHILD_WORKTREE_ID,
        worktree_instance_id: FEDERATED_INSTANCE_ID,
        terminal_handle: 'term_fed_1',
        setup_state: 'not_applicable',
        effects: [],
        residualResources: []
      },
      terminal: null,
      observation: { status: 'live', exactWorker: true }
    })
    const modernShow = await showFederatedWorker({
      runtime,
      db,
      dispatchId: modern.dispatch.id,
      dispatch: modern.dispatch,
      federated: modern.federated
    })
    expect(modernShow).toMatchObject({
      worker: {
        worktreeId: CHILD_WORKTREE_ID,
        worktreeInstanceId: FEDERATED_INSTANCE_ID
      }
    })
    expect(db.getFederatedDispatch(modern.dispatch.id)?.remote_worktree_instance_id).toBe(
      FEDERATED_INSTANCE_ID
    )

    const legacy = makeFederated()
    vi.spyOn(runtime, 'callOrchestrationWorkerServer').mockResolvedValueOnce({
      runtimeEpoch: 'epoch-fed-old',
      attachment: {
        state: 'ready',
        stage: 'input_accepted',
        last_error: null,
        worktree_id: CHILD_WORKTREE_ID,
        terminal_handle: 'term_fed_old',
        setup_state: 'not_applicable',
        effects: [],
        residualResources: []
      },
      terminal: null,
      observation: { status: 'live', exactWorker: true }
    })
    const legacyShow = await showFederatedWorker({
      runtime,
      db,
      dispatchId: legacy.dispatch.id,
      dispatch: legacy.dispatch,
      federated: legacy.federated
    })
    expect(legacyShow).toMatchObject({
      worker: {
        worktreeId: CHILD_WORKTREE_ID,
        worktreeInstanceId: null
      }
    })
  })

  it('migrates v55 databases to v56 leaving pre-migration worktree_instance_id columns NULL', () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-v56-migration-'))
    tempDirs.push(dir)
    const dbPath = join(dir, 'orchestration.db')

    const initial = new OrchestrationDb(dbPath)
    const run = initial.createRun({
      objective: 'upgrade',
      coordinatorHandle: 'term_coord',
      coordinatorPaneKey: null
    })
    const task = initial.createTask({ runId: run.id, spec: 'pre-v56 worker' })
    const { dispatch } = initial.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: 10,
      taskId: task.id,
      startOptions: { agent: 'codex' }
    })
    initial.recordWorkerStage({
      dispatchId: dispatch.id,
      stage: 'worktree_created',
      worktreeId: CHILD_WORKTREE_ID
    })
    initial.close()

    // Downgrade file shape to v55 (drop peer-run view/triggers and v56 columns, stamp user_version = 55).
    const raw = new Database(dbPath)
    raw.exec(`
      DROP TRIGGER IF EXISTS trg_peer_run_dispatch_insert;
      DROP TRIGGER IF EXISTS trg_peer_run_dispatch_status;
      DROP TRIGGER IF EXISTS trg_peer_run_dispatch_progress;
      DROP TRIGGER IF EXISTS trg_peer_run_worker_state;
      DROP TRIGGER IF EXISTS trg_peer_run_task_status;
      DROP TRIGGER IF EXISTS trg_peer_run_correction;
      DROP VIEW IF EXISTS peer_run_dispatch_state;
    `)
    raw.exec('ALTER TABLE worker_dispatches DROP COLUMN worktree_instance_id')
    raw.exec('ALTER TABLE federated_dispatches DROP COLUMN remote_worktree_instance_id')
    raw.exec('ALTER TABLE remote_dispatch_attachments DROP COLUMN worktree_instance_id')
    raw.exec('ALTER TABLE remote_dispatches DROP COLUMN worktree_instance_id')
    raw.pragma('user_version = 55')
    raw.close()

    const migrated = new OrchestrationDb(dbPath)
    try {
      expect(migrated.db.pragma('user_version', { simple: true })).toBe(56)
      expect(migrated.hasColumn('worker_dispatches', 'worktree_instance_id')).toBe(true)
      expect(migrated.hasColumn('federated_dispatches', 'remote_worktree_instance_id')).toBe(true)
      expect(migrated.hasColumn('remote_dispatch_attachments', 'worktree_instance_id')).toBe(true)
      expect(migrated.hasColumn('remote_dispatches', 'worktree_instance_id')).toBe(true)
      expect(migrated.getWorkerDispatch(dispatch.id)).toMatchObject({
        worktree_id: CHILD_WORKTREE_ID,
        worktree_instance_id: null
      })
    } finally {
      migrated.close()
    }
  })
})
