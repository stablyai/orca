import { randomUUID } from 'node:crypto'
import { afterEach, describe, expect, it } from 'vitest'
import type { OrcaRuntimeService } from '../../../../../../orca-runtime'
import { OrchestrationDb } from '../../../../../../orchestration/db/orchestration-db'
import '../../../../../../orchestration/db/contract-constants'
import '../../../../../../orchestration/db/messages/mailbox-routing-page'
import '../../../../../../orchestration/db/dispatch-row-writer'
import '../../../../../../orchestration/db/attempt-outcome-projection'
import { launchFederatedWorkerAgent } from '../../../../../../orchestration/legacy-remote/federated-worker-agent-launch'
import { exposeWorker } from '../../observation/worker-observation'
import { createOrcaSessionId } from '../../../../../../../../shared/agent-session/identity/orca-session-address'
import { worktreeWorkspaceKey } from '../../../../../../../../shared/workspace/identity/workspace-scope'
import { createWorkerWorktree } from './worker-worktree-creation'

type ManagedRepo = Awaited<ReturnType<OrcaRuntimeService['showRepo']>>
type CreatedManagedWorktree = Awaited<ReturnType<OrcaRuntimeService['createManagedWorktree']>>

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: each stub provides only the runtime members the creation path invokes.
const stub = <T>(members: Partial<T>): T => members as T

describe('created worktree instanceId on worker effects', () => {
  let db: OrchestrationDb
  afterEach(() => db?.close())

  it('persists and exposes created_child instanceId on the worker dispatch record', async () => {
    db = new OrchestrationDb(':memory:')
    const runId = db.createRun({
      objective: 'closeout match',
      coordinatorHandle: 'term_coord',
      coordinatorPaneKey: null
    }).id
    const task = db.createTask({ runId, spec: 'work' })
    const { dispatch } = db.createStartingWorkerDispatch({
      creator: { kind: 'session', orcaSessionId: createOrcaSessionId(randomUUID) },
      maxDepth: Number.MAX_SAFE_INTEGER,
      taskId: task.id,
      startOptions: {},
      chatLineage: false
    })
    const instanceId = '11111111-1111-4111-8111-111111111111'
    const runtime = stub<OrcaRuntimeService>({
      showRepo: async () => stub<ManagedRepo>({ id: 'repo-1', path: '/tmp/repo' }),
      createManagedWorktree: async () =>
        stub<CreatedManagedWorktree>({
          worktree: stub<CreatedManagedWorktree['worktree']>({
            id: 'repo-1::/tmp/repo-wt',
            repoId: 'repo-1',
            displayName: 'child-wt',
            instanceId,
            createdAt: 1_700_000_000_000
          }),
          startupTerminal: stub<NonNullable<CreatedManagedWorktree['startupTerminal']>>({
            handle: 'term_worker'
          })
        }),
      listTerminals: async () => ({ terminals: [], totalCount: 0, truncated: false })
    })

    await createWorkerWorktree({
      runtime,
      db,
      dispatchId: dispatch.id,
      requestedWorktree: 'new-child',
      target: { repoSelector: 'repo-1', parentWorktreeId: 'repo-1::/tmp/repo' },
      params: { name: 'child-wt', from: 'term_coord' },
      agent: 'codex',
      withAgentTerminal: true,
      effects: []
    })

    const shown = exposeWorker(db.getWorkerDispatch(dispatch.id)!)
    const expectedEffect = {
      kind: 'worktree',
      action: 'created_child',
      id: 'repo-1::/tmp/repo-wt',
      instanceId,
      name: 'child-wt',
      createdAt: 1_700_000_000_000
    }
    expect(shown.effects).toContainEqual(expect.objectContaining(expectedEffect))
    expect(shown.residualResources).toContainEqual(expect.objectContaining(expectedEffect))
  })

  it('persists created_child instanceId on federated remote dispatch attachments', async () => {
    db = new OrchestrationDb(':memory:')
    const dispatchId = 'ctx_remote_child'
    db.createRemoteDispatchAttachment({
      runId: 'run-home',
      dispatchId,
      taskId: 'task_remote_child',
      homePeerFingerprint: 'home_peer',
      protocolVersion: 1,
      runtimeEpoch: 'worker_epoch',
      mutationReceipt: {
        callerFingerprint: 'home_peer',
        requestId: 'attach_remote_child',
        method: 'orchestration.federationAttachStart',
        payloadHash: 'attach_hash'
      }
    })
    const instanceId = '22222222-2222-4222-8222-222222222222'
    const runtime = stub<OrcaRuntimeService>({
      showRepo: async () => stub<ManagedRepo>({ id: 'repo-remote', path: '/srv/repo' }),
      createManagedWorktree: async () =>
        stub<CreatedManagedWorktree>({
          worktree: stub<CreatedManagedWorktree['worktree']>({
            id: 'repo-remote::/srv/repo-wt',
            repoId: 'repo-remote',
            displayName: 'remote-child',
            instanceId,
            createdAt: 1_700_000_000_123
          }),
          startupTerminal: stub<NonNullable<CreatedManagedWorktree['startupTerminal']>>({
            handle: 'term_remote_worker'
          })
        }),
      listTerminals: async () => ({ terminals: [], totalCount: 0, truncated: false })
    })

    const effects: Parameters<typeof launchFederatedWorkerAgent>[0]['effects'] = []
    await launchFederatedWorkerAgent({
      runtime,
      db,
      params: {
        runId: 'run-home',
        dispatchId,
        taskId: 'task_remote_child',
        taskSpec: 'work',
        protocolVersion: 3,
        worktree: 'new-child',
        repo: 'repo-remote',
        name: 'remote-child',
        crossStoreParent: {
          installationId: 'home-install',
          workspaceKey: worktreeWorkspaceKey('repo::/parent'),
          instanceId: 'parent-inst'
        }
      },
      agent: 'codex',
      launchPreferences: undefined,
      setupSource: 'orchestration_default',
      effects,
      onSetup: () => {},
      onStage: () => {}
    })

    const attachment = db.getRemoteDispatchAttachment(dispatchId)!
    expect(JSON.parse(attachment.effects)).toContainEqual(
      expect.objectContaining({
        kind: 'worktree',
        action: 'created_child',
        id: 'repo-remote::/srv/repo-wt',
        instanceId,
        name: 'remote-child',
        createdAt: 1_700_000_000_123
      })
    )
  })
})
