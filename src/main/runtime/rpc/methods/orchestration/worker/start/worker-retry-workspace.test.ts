import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY,
  ORCHESTRATION_FEDERATION_RUNTIME_CAPABILITY,
  ORCHESTRATION_REMOTE_OWNED_WORKERS_RUNTIME_CAPABILITY,
  ORCHESTRATION_WORKER_RESOURCES_RUNTIME_CAPABILITY,
  ORCHESTRATION_WORKER_LAUNCH_PREFERENCES_RUNTIME_CAPABILITY
} from '../../../../../../../shared/orchestration/orchestration-runtime-capabilities'
import { WorkerStartParams } from '../../../../../../../shared/rpc-contract/orchestration/orchestration-worker-start-params'
import { OrcaRuntimeService } from '../../../../../orca-runtime'
import { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import { peerCoordinatorCaller } from '../../../../../orchestration/addressing/orchestration-caller-identity'
import { getRemoteDispatch } from '../../../../../orchestration/db/remote-owned/remote-dispatch-records'
import {
  openRemoteRunLink,
  remoteServerPin
} from '../../../../../orchestration/db/remote-owned/remote-run-links'
import {
  recordRemoteStart,
  reserveRemotePlacement
} from '../../../../../orchestration/db/remote-owned/remote-placements'
import { importRemoteOwnedItem } from '../../../../../orchestration/db/remote-owned/remote-owned-import'
import { startRemoteOwnedWorker } from '../../../../../orchestration/federation/remote-owned/remote-owned-start'
import { OrchestrationError } from '../../../../../orchestration/orchestration-error'
import { eraseRpcMethods, isStreamingMethod, type RpcContext } from '../../../../core'
import { ORCHESTRATION_METHODS } from '../../orchestration'
import { startWorker } from '../worker-start-method'
import { withRetryWorkerLaunchDefaults } from './worker-retry-launch-defaults'
import {
  coordinatorPaneKey,
  createWorkerReleaseFixture,
  isStartReceipt,
  type WorkerReleaseFixture
} from '../release/worker-release.test-fixture'

const COORDINATOR_WORKSPACE = 'folder:coord-home'
const WORKER_WORKSPACE = '32a0226d-0000-4000-8000-000000000001::/workspaces/orca/feature-wt'
const WORKER_FOLDER_WORKSPACE = 'folder:worker-project'
const OTHER_WORKSPACE = '32a0226d-0000-4000-8000-000000000002::/workspaces/orca/other-branch'
const TERMINAL_WORKSPACE = '32a0226d-0000-4000-8000-000000000003::/workspaces/orca/terminal-wt'

function requireStartReceipt(value: unknown): {
  dispatchId: string
  state: string
  lastError?: unknown
} {
  if (!isStartReceipt(value)) {
    throw new Error(`expected worker start receipt with dispatchId, got: ${JSON.stringify(value)}`)
  }
  return value
}

function createRetryWorkspaceFixture() {
  const base: WorkerReleaseFixture = createWorkerReleaseFixture()
  const { db, runtime, activeRunId } = base
  const existingWorkspaces = new Map<string, { id: string; repoId: string }>([
    [COORDINATOR_WORKSPACE, { id: COORDINATOR_WORKSPACE, repoId: 'folder-repo' }],
    [WORKER_WORKSPACE, { id: WORKER_WORKSPACE, repoId: 'repo-orca' }],
    [WORKER_FOLDER_WORKSPACE, { id: WORKER_FOLDER_WORKSPACE, repoId: 'folder-worker' }],
    [OTHER_WORKSPACE, { id: OTHER_WORKSPACE, repoId: 'repo-orca' }],
    [TERMINAL_WORKSPACE, { id: TERMINAL_WORKSPACE, repoId: 'repo-orca' }]
  ])
  let seq = 0

  vi.spyOn(runtime, 'showTerminal').mockImplementation(async (handle) => {
    const worktreeId =
      handle === 'term_coord'
        ? COORDINATOR_WORKSPACE
        : handle === 'term_existing_agent'
          ? TERMINAL_WORKSPACE
          : WORKER_WORKSPACE
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: worker start reads only handle, worktreeId, status.
    return { handle, worktreeId, status: 'running' } as never
  })

  vi.spyOn(runtime, 'showManagedTerminalWorkspace').mockImplementation(async (selector) => {
    const key = selector.startsWith('id:') ? selector.slice(3) : selector
    const workspace = existingWorkspaces.get(key)
    if (!workspace) {
      throw new Error('selector_not_found')
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: worker start reads only workspace id and repoId.
    return workspace as never
  })

  vi.spyOn(runtime, 'createTerminal').mockImplementation(async (target, options) => {
    seq += 1
    const raw = target ?? ''
    const key = raw.startsWith('id:') ? raw.slice(3) : raw
    return { handle: `term_worker_${seq}`, worktreeId: key, title: options?.title ?? 'worker' }
  })

  vi.spyOn(runtime, 'getTerminalPaneKey').mockImplementation((handle) => {
    if (handle === 'term_coord') {
      return coordinatorPaneKey
    }
    if (handle === 'term_existing_agent') {
      return 'tab_existing_agent:cccccccc-cccc-4ccc-8ccc-cccccccccccc'
    }
    const match = /^term_worker_(\d+)$/.exec(handle)
    return match
      ? `tab_worker_${match[1]}:bbbbbbbb-bbbb-4bbb-8bbb-${match[1].padStart(12, '0')}`
      : null
  })

  vi.spyOn(runtime, 'getTerminalProcessIncarnation').mockImplementation((handle) => {
    if (handle === 'term_existing_agent') {
      return 'pty-existing-agent:22222222-2222-4222-8222-222222222222'
    }
    const match = /^term_worker_(\d+)$/.exec(handle)
    return match
      ? `pty-worker-${match[1]}:11111111-1111-4111-8111-${match[1].padStart(12, '0')}`
      : null
  })

  vi.spyOn(runtime, 'getOrchestrationDispatchAuthority').mockImplementation((handle) => {
    const paneKey = runtime.getTerminalPaneKey(handle)
    const processIncarnation = runtime.getTerminalProcessIncarnation(handle)
    if (!paneKey || !processIncarnation || handle === 'term_coord') {
      return null
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: worker start reads only these authority fields.
    return {
      terminalHandle: handle,
      paneKey,
      processIncarnation,
      hostScope: { kind: 'local', hostId: 'local' }
    } as never
  })

  async function callRpc(
    name: string,
    params: Record<string, unknown>,
    ctx: RpcContext = { runtime }
  ) {
    const method = eraseRpcMethods(ORCHESTRATION_METHODS).find(
      (candidate) => candidate.name === name
    )
    if (!method || isStreamingMethod(method)) {
      throw new Error(`Method not found: ${name}`)
    }
    return method.handler(method.params ? method.params.parse(params) : undefined, ctx)
  }

  async function startFailedWorkerInWorkspace(
    workspaceId: string = WORKER_WORKSPACE
  ): Promise<{ taskId: string; dispatchId: string }> {
    const task = db.createTask({ spec: 'fix issue in target workspace', runId: activeRunId })
    const started = await callRpc('orchestration.workerStart', {
      task: task.id,
      from: 'term_coord',
      worktree: `id:${workspaceId}`,
      agent: 'codex'
    })
    if (!isStartReceipt(started)) {
      throw new Error('expected start receipt')
    }
    expect(started.state).toBe('ready')
    expect(db.getWorkerDispatch(started.dispatchId)?.worktree_id).toBe(workspaceId)
    expect(
      db.settleWorkerReport({
        taskId: task.id,
        dispatchId: started.dispatchId,
        outcome: 'failed',
        result: 'usage limit reached'
      }).action
    ).toBe('settled')
    await expect(
      callRpc('orchestration.workerRelease', { dispatch: started.dispatchId })
    ).resolves.toMatchObject({ state: 'released' })
    return { taskId: task.id, dispatchId: started.dispatchId }
  }

  return {
    db,
    runtime,
    activeRunId,
    existingWorkspaces,
    callRpc,
    startFailedWorkerInWorkspace
  }
}

describe('worker-start --retry-of workspace inheritance', () => {
  let activeDb: ReturnType<typeof createRetryWorkspaceFixture>['db'] | null = null

  afterEach(() => {
    activeDb?.close()
    activeDb = null
    vi.restoreAllMocks()
  })

  it('reuses the retried workspace (git worktree or folder) when --worktree is omitted', async () => {
    const { db, runtime, callRpc, startFailedWorkerInWorkspace } = createRetryWorkspaceFixture()
    activeDb = db
    const gitAttempt = await startFailedWorkerInWorkspace(WORKER_WORKSPACE)
    const gitRetry = requireStartReceipt(
      await callRpc('orchestration.workerStart', {
        task: gitAttempt.taskId,
        from: 'term_coord',
        retryOf: gitAttempt.dispatchId,
        agent: 'claude'
      })
    )
    expect(gitRetry.state).toBe('ready')
    expect(vi.mocked(runtime.createTerminal).mock.calls[1]?.[0]).toBe(`id:${WORKER_WORKSPACE}`)
    expect(db.getWorkerDispatch(gitRetry.dispatchId)?.worktree_id).toBe(WORKER_WORKSPACE)

    const folderAttempt = await startFailedWorkerInWorkspace(WORKER_FOLDER_WORKSPACE)
    const folderRetry = requireStartReceipt(
      await callRpc('orchestration.workerStart', {
        task: folderAttempt.taskId,
        from: 'term_coord',
        retryOf: folderAttempt.dispatchId,
        agent: 'claude'
      })
    )
    expect(folderRetry.state).toBe('ready')
    expect(vi.mocked(runtime.createTerminal).mock.calls[3]?.[0]).toBe(
      `id:${WORKER_FOLDER_WORKSPACE}`
    )
    expect(db.getWorkerDispatch(folderRetry.dispatchId)?.worktree_id).toBe(WORKER_FOLDER_WORKSPACE)
  })

  it('lets an explicit --worktree (including current) override the retried workspace', async () => {
    const { db, runtime, callRpc, startFailedWorkerInWorkspace } = createRetryWorkspaceFixture()
    activeDb = db
    const first = await startFailedWorkerInWorkspace(WORKER_WORKSPACE)

    const otherRetry = await callRpc('orchestration.workerStart', {
      task: first.taskId,
      from: 'term_coord',
      retryOf: first.dispatchId,
      worktree: `id:${OTHER_WORKSPACE}`,
      agent: 'claude'
    })
    expect(otherRetry).toMatchObject({ state: 'ready' })
    expect(vi.mocked(runtime.createTerminal).mock.calls[1]?.[0]).toBe(`id:${OTHER_WORKSPACE}`)

    const second = await startFailedWorkerInWorkspace(WORKER_WORKSPACE)
    const currentRetry = await callRpc('orchestration.workerStart', {
      task: second.taskId,
      from: 'term_coord',
      retryOf: second.dispatchId,
      worktree: 'current',
      agent: 'claude'
    })
    expect(currentRetry).toMatchObject({ state: 'ready' })
    expect(vi.mocked(runtime.createTerminal).mock.calls[3]?.[0]).toBe(`id:${COORDINATOR_WORKSPACE}`)
  })

  it('fails clearly when the original workspace was removed or never recorded', async () => {
    const { db, runtime, existingWorkspaces, callRpc, startFailedWorkerInWorkspace } =
      createRetryWorkspaceFixture()
    activeDb = db
    const removed = await startFailedWorkerInWorkspace(WORKER_WORKSPACE)
    existingWorkspaces.delete(WORKER_WORKSPACE)

    await expect(
      callRpc('orchestration.workerStart', {
        task: removed.taskId,
        from: 'term_coord',
        retryOf: removed.dispatchId,
        agent: 'claude'
      })
    ).rejects.toMatchObject({
      code: 'worker_workspace_gone',
      message: expect.stringMatching(/no longer exists.*--worktree/)
    })

    // A prior worker that failed before any workspace was created has no recorded workspace.
    const unrecorded = await startFailedWorkerInWorkspace(OTHER_WORKSPACE)
    db.db
      .prepare(
        "UPDATE worker_dispatches SET worktree_id = NULL, start_options = '{}' WHERE dispatch_id = ?"
      )
      .run(unrecorded.dispatchId)

    await expect(
      callRpc('orchestration.workerStart', {
        task: unrecorded.taskId,
        from: 'term_coord',
        retryOf: unrecorded.dispatchId,
        agent: 'claude'
      })
    ).rejects.toMatchObject({
      code: 'worker_workspace_gone',
      message: expect.stringMatching(/no recorded workspace.*--worktree/)
    })
    expect(runtime.createTerminal).toHaveBeenCalledTimes(2)
  })

  it('falls back to start_options.resolvedWorktreeId when an older row has null worktree_id', async () => {
    const { db, runtime, callRpc, startFailedWorkerInWorkspace } = createRetryWorkspaceFixture()
    activeDb = db
    const first = await startFailedWorkerInWorkspace(WORKER_WORKSPACE)
    db.db
      .prepare('UPDATE worker_dispatches SET worktree_id = NULL WHERE dispatch_id = ?')
      .run(first.dispatchId)

    const retried = await callRpc('orchestration.workerStart', {
      task: first.taskId,
      from: 'term_coord',
      retryOf: first.dispatchId,
      agent: 'claude'
    })
    expect(retried).toMatchObject({ state: 'ready' })
    expect(vi.mocked(runtime.createTerminal).mock.calls[1]?.[0]).toBe(`id:${WORKER_WORKSPACE}`)
  })

  it('refuses retrying a failed context-only Dispatch without --worktree instead of landing in current', async () => {
    const { db, runtime, activeRunId, callRpc } = createRetryWorkspaceFixture()
    activeDb = db
    const task = db.createTask({ spec: 'context-only dispatch task', runId: activeRunId })
    const dispatch = db.createDispatchContext({
      taskId: task.id,
      assigneeHandle: 'term_external',
      creator: { kind: 'terminal', handle: 'term_coord', paneKey: coordinatorPaneKey },
      maxDepth: 2
    })
    db.failDispatch(dispatch.id, 'delivery failed')

    await expect(
      callRpc('orchestration.workerStart', {
        task: task.id,
        from: 'term_coord',
        retryOf: dispatch.id,
        agent: 'claude'
      })
    ).rejects.toMatchObject({
      code: 'worker_workspace_gone',
      message: expect.stringMatching(/no recorded workspace.*--worktree/)
    })
    expect(runtime.createTerminal).not.toHaveBeenCalled()

    const explicit = await callRpc('orchestration.workerStart', {
      task: task.id,
      from: 'term_coord',
      retryOf: dispatch.id,
      worktree: `id:${WORKER_WORKSPACE}`,
      agent: 'claude'
    })
    expect(explicit).toMatchObject({ state: 'ready' })
    expect(vi.mocked(runtime.createTerminal).mock.calls[0]?.[0]).toBe(`id:${WORKER_WORKSPACE}`)
  })

  it('keeps non-retry and --terminal starts unchanged when --worktree is omitted', async () => {
    const { db, runtime, activeRunId, callRpc, startFailedWorkerInWorkspace } =
      createRetryWorkspaceFixture()
    activeDb = db
    const freshTask = db.createTask({ spec: 'fresh non-retry task', runId: activeRunId })
    const fresh = await callRpc('orchestration.workerStart', {
      task: freshTask.id,
      from: 'term_coord',
      agent: 'codex'
    })
    expect(fresh).toMatchObject({ state: 'ready' })
    expect(vi.mocked(runtime.createTerminal).mock.calls[0]?.[0]).toBe(`id:${COORDINATOR_WORKSPACE}`)

    const prior = await startFailedWorkerInWorkspace(WORKER_WORKSPACE)
    const terminalRetry = requireStartReceipt(
      await callRpc('orchestration.workerStart', {
        task: prior.taskId,
        from: 'term_coord',
        retryOf: prior.dispatchId,
        terminal: 'term_existing_agent'
      })
    )
    expect(terminalRetry.state).toBe('ready')
    expect(db.getWorkerDispatch(terminalRetry.dispatchId)?.worktree_id).toBe(TERMINAL_WORKSPACE)
  })

  it('handles server-owned --on retries, refuses omitting --on, and rejects missing remote workspaces', async () => {
    const home = createRetryWorkspaceFixture()
    const server = createWorkerReleaseFixture()
    activeDb = home.db
    const remoteWorkspaces = new Map<string, { id: string; repoId: string }>([
      [WORKER_WORKSPACE, { id: WORKER_WORKSPACE, repoId: 'repo-remote' }]
    ])
    const remoteServer = {
      environmentId: 'env_remote',
      name: 'm4 air',
      peerFingerprint: 'fp_remote',
      homePeerFingerprint: 'fp_home',
      pairingRevision: 1
    }
    const otherServer = {
      environmentId: 'env_other',
      name: 'linux-box',
      peerFingerprint: 'fp_other',
      homePeerFingerprint: 'fp_home',
      pairingRevision: 1
    }
    try {
      vi.spyOn(server.runtime, 'showManagedTerminalWorkspace').mockImplementation(async (sel) => {
        const key = sel.startsWith('id:') ? sel.slice(3) : sel
        const found = remoteWorkspaces.get(key)
        if (!found) {
          throw new Error('selector_not_found')
        }
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: worker start reads only workspace id and repoId.
        return found as never
      })
      vi.spyOn(server.runtime, 'createTerminal').mockImplementation(async (target, options) => {
        const raw = target ?? ''
        return {
          handle: 'term_worker',
          worktreeId: raw.startsWith('id:') ? raw.slice(3) : raw,
          title: options?.title ?? 'worker'
        }
      })
      vi.spyOn(home.runtime, 'ensureOrchestrationFederationRelay').mockImplementation(() => {})
      vi.spyOn(home.runtime, 'resolveOrchestrationWorkerServer').mockImplementation(async (sel) =>
        sel === 'linux-box' || sel === 'env_other' ? otherServer : remoteServer
      )
      vi.spyOn(home.runtime, 'callOrchestrationWorkerServer').mockImplementation(
        async (_env, method, payload, _timeout, meta) => {
          if (method === 'status.get') {
            return {
              runtimeId: 'rt_remote',
              capabilities: [
                ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY,
                ORCHESTRATION_REMOTE_OWNED_WORKERS_RUNTIME_CAPABILITY,
                ORCHESTRATION_WORKER_RESOURCES_RUNTIME_CAPABILITY
              ]
            }
          }
          const caller = peerCoordinatorCaller(
            server.db.admitPeerRun({
              peerFingerprint: 'fp_home',
              peerRun: meta!.orchestrationPeerRun!
            })
          )
          return startWorker(
            WorkerStartParams.parse({ ...Object(payload), from: caller.address }),
            {
              runtime: server.runtime,
              orchestrationCaller: caller
            }
          )
        }
      )

      const first = await startRemoteOwnedWorker(
        home.runtime,
        WorkerStartParams.parse({
          from: 'term_coord',
          on: 'm4 air',
          worktree: `id:${WORKER_WORKSPACE}`,
          spec: 'remote task',
          agent: 'codex'
        }),
        { runtime: home.runtime },
        'req_remote_1'
      )
      if (!isStartReceipt(first) || !('taskId' in first) || typeof first.taskId !== 'string') {
        throw new Error('expected remote start receipt')
      }
      const conversationId = getRemoteDispatch(home.db, first.dispatchId)!.conversation_id
      const stopRemoteAttempt = (dispatchId: string) => {
        server.db.beginWorkerStop(dispatchId, 'epoch')
        server.db.settleWorkerStop(dispatchId)
        for (const item of server.db.listPendingFederationRelay(conversationId, 'to_home')) {
          importRemoteOwnedItem(home.db, remoteServerPin(remoteServer), {
            conversationId,
            sequence: item.sequence,
            messageId: item.message_id,
            kind: item.kind,
            payload: item.payload
          })
        }
      }
      stopRemoteAttempt(first.dispatchId)

      // Omitting both --on and --worktree must refuse with the server name, never land in current.
      await expect(
        home.callRpc('orchestration.workerStart', {
          from: 'term_coord',
          task: first.taskId,
          retryOf: first.dispatchId,
          agent: 'claude'
        })
      ).rejects.toMatchObject({
        code: 'invalid_argument',
        message: expect.stringMatching(/m4 air.*--on 'm4 air'.*--worktree/)
      })
      expect(home.runtime.createTerminal).not.toHaveBeenCalled()

      // Naming a different server without --worktree must not inherit m4 air's workspace.
      await expect(
        startRemoteOwnedWorker(
          home.runtime,
          WorkerStartParams.parse({
            from: 'term_coord',
            on: 'linux-box',
            task: first.taskId,
            retryOf: first.dispatchId,
            agent: 'claude'
          }),
          { runtime: home.runtime },
          'req_remote_wrong_server'
        )
      ).rejects.toThrow(/cannot retry/)

      // Same server without --worktree reuses the remote workspace.
      const retried = requireStartReceipt(
        await startRemoteOwnedWorker(
          home.runtime,
          WorkerStartParams.parse({
            from: 'term_coord',
            on: 'm4 air',
            task: first.taskId,
            retryOf: first.dispatchId,
            agent: 'claude'
          }),
          { runtime: home.runtime },
          'req_remote_2'
        )
      )
      expect(retried.state).toBe('ready')
      expect(server.db.getWorkerDispatch(retried.dispatchId)?.worktree_id).toBe(WORKER_WORKSPACE)

      // Peer-side resolution when home has no cached worktree_id.
      stopRemoteAttempt(retried.dispatchId)
      home.db.db
        .prepare('UPDATE remote_dispatches SET worktree_id = NULL WHERE dispatch_id = ?')
        .run(retried.dispatchId)
      const peerResolved = requireStartReceipt(
        await startRemoteOwnedWorker(
          home.runtime,
          WorkerStartParams.parse({
            from: 'term_coord',
            on: 'm4 air',
            task: first.taskId,
            retryOf: retried.dispatchId,
            agent: 'claude'
          }),
          { runtime: home.runtime },
          'req_remote_3'
        )
      )
      expect(peerResolved.state).toBe('ready')
      expect(server.db.getWorkerDispatch(peerResolved.dispatchId)?.worktree_id).toBe(
        WORKER_WORKSPACE
      )

      // Missing remote workspace fails clearly asking for --worktree.
      stopRemoteAttempt(peerResolved.dispatchId)
      remoteWorkspaces.delete(WORKER_WORKSPACE)
      await expect(
        startRemoteOwnedWorker(
          home.runtime,
          WorkerStartParams.parse({
            from: 'term_coord',
            on: 'm4 air',
            task: first.taskId,
            retryOf: peerResolved.dispatchId,
            agent: 'claude'
          }),
          { runtime: home.runtime },
          'req_remote_4'
        )
      ).rejects.toMatchObject({
        code: 'worker_workspace_gone',
        message: expect.stringMatching(/no longer exists.*--worktree/)
      })
    } finally {
      server.db.close()
    }
  })

  it('handles legacy federated --on retries, refuses omitting --on, and omits no-effects claim on failed attach', async () => {
    const { db, runtime, activeRunId, callRpc } = createRetryWorkspaceFixture()
    activeDb = db
    vi.spyOn(runtime, 'ensureOrchestrationFederationRelay').mockImplementation(() => {})
    const legacyServer = {
      environmentId: 'env_legacy',
      name: 'legacy-box',
      peerFingerprint: 'fp_legacy',
      pairingRevision: 1
    }
    vi.spyOn(runtime, 'resolveOrchestrationWorkerServer').mockResolvedValue(legacyServer)
    let remoteWorkspaceExists: 'ok' | 'throw_selector_not_found' | 'failed_worktree_resolve' = 'ok'
    const attachPayloads: Record<string, unknown>[] = []
    vi.spyOn(runtime, 'callOrchestrationWorkerServer').mockImplementation(
      async (_env, method, payload) => {
        if (method === 'status.get') {
          return {
            runtimeId: 'rt_legacy',
            capabilities: [
              ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY,
              ORCHESTRATION_FEDERATION_RUNTIME_CAPABILITY,
              ORCHESTRATION_WORKER_LAUNCH_PREFERENCES_RUNTIME_CAPABILITY
            ]
          }
        }
        const record = payload && typeof payload === 'object' ? { ...payload } : {}
        attachPayloads.push(record)
        const dispatchId = 'dispatchId' in record ? String(record.dispatchId) : 'ctx_unknown'
        const worktree = 'worktree' in record ? String(record.worktree) : ''
        if (remoteWorkspaceExists === 'throw_selector_not_found') {
          throw new OrchestrationError('selector_not_found', `No workspace matches ${worktree}`, {
            flag: '--worktree',
            value: worktree
          })
        }
        if (remoteWorkspaceExists === 'failed_worktree_resolve') {
          return {
            dispatchId,
            state: 'failed',
            failedStage: 'worktree_resolve',
            lastError: `Worktree ${worktree} was not found on the selected worker server.`
          }
        }
        return {
          dispatchId,
          state: 'ready',
          runtimeEpoch: 'rt_legacy',
          worktreeId: WORKER_WORKSPACE,
          terminalHandle: 'term_legacy_worker'
        }
      }
    )

    const mutation = (requestId: string) => ({
      runtime,
      orchestrationMutation: {
        callerFingerprint: 'caller_coord',
        requestId,
        method: 'orchestration.workerStart',
        payloadHash: `hash_${requestId}`
      }
    })
    const task = db.createTask({ spec: 'legacy federated task', runId: activeRunId })
    const first = await callRpc(
      'orchestration.workerStart',
      {
        task: task.id,
        from: 'term_coord',
        on: 'legacy-box',
        worktree: `id:${WORKER_WORKSPACE}`,
        agent: 'codex'
      },
      mutation('req_legacy_1')
    )
    if (!isStartReceipt(first)) {
      throw new Error('expected legacy federated start receipt')
    }
    expect(first.state).toBe('ready')
    expect(
      db.settleWorkerReport({
        taskId: task.id,
        dispatchId: first.dispatchId,
        outcome: 'failed',
        result: 'failed on legacy server'
      }).action
    ).toBe('settled')

    // Retrying without --on and without --worktree must refuse naming legacy-box.
    await expect(
      callRpc('orchestration.workerStart', {
        task: task.id,
        from: 'term_coord',
        retryOf: first.dispatchId,
        agent: 'claude'
      })
    ).rejects.toMatchObject({
      code: 'invalid_argument',
      message: expect.stringMatching(/legacy-box.*--on 'legacy-box'.*--worktree/)
    })
    expect(runtime.createTerminal).not.toHaveBeenCalled()

    // Retrying with --on legacy-box and no --worktree reuses remote_worktree_id.
    const retried = requireStartReceipt(
      await callRpc(
        'orchestration.workerStart',
        {
          task: task.id,
          from: 'term_coord',
          on: 'legacy-box',
          retryOf: first.dispatchId,
          agent: 'claude'
        },
        mutation('req_legacy_2')
      )
    )
    expect(retried.state).toBe('ready')
    expect(attachPayloads[1]).toMatchObject({ worktree: `id:${WORKER_WORKSPACE}` })
    db.settleWorkerReport({
      taskId: task.id,
      dispatchId: retried.dispatchId,
      outcome: 'failed',
      result: 'second legacy failure'
    })

    // Missing remote workspace on pre-attach throw: failed receipt asks for --worktree without claiming no effects.
    remoteWorkspaceExists = 'throw_selector_not_found'
    const thrownMissing = requireStartReceipt(
      await callRpc(
        'orchestration.workerStart',
        {
          task: task.id,
          from: 'term_coord',
          on: 'legacy-box',
          retryOf: retried.dispatchId,
          agent: 'claude'
        },
        mutation('req_legacy_3')
      )
    )
    expect(thrownMissing).toMatchObject({
      state: 'failed',
      lastError: expect.stringMatching(/no longer exists.*--worktree/)
    })
    expect(String(thrownMissing.lastError)).not.toMatch(
      /no effects were applied|nothing was started/i
    )

    // Retrying a failed federated attempt that never recorded a remote worktree asks for --worktree.
    await expect(
      callRpc(
        'orchestration.workerStart',
        {
          task: task.id,
          from: 'term_coord',
          on: 'legacy-box',
          retryOf: thrownMissing.dispatchId,
          agent: 'claude'
        },
        mutation('req_legacy_4')
      )
    ).rejects.toMatchObject({
      code: 'worker_workspace_gone',
      message: expect.stringMatching(/no recorded workspace.*--worktree/)
    })

    // Missing remote workspace via failed worktree_resolve receipt also asks for --worktree without claiming no effects.
    const task2 = db.createTask({ spec: 'legacy federated task 2', runId: activeRunId })
    remoteWorkspaceExists = 'ok'
    const ready2 = requireStartReceipt(
      await callRpc(
        'orchestration.workerStart',
        {
          task: task2.id,
          from: 'term_coord',
          on: 'legacy-box',
          worktree: `id:${WORKER_WORKSPACE}`,
          agent: 'codex'
        },
        mutation('req_legacy_5')
      )
    )
    db.settleWorkerReport({
      taskId: task2.id,
      dispatchId: ready2.dispatchId,
      outcome: 'failed',
      result: 'failed before worktree_resolve retry'
    })
    remoteWorkspaceExists = 'failed_worktree_resolve'
    const receiptMissing = requireStartReceipt(
      await callRpc(
        'orchestration.workerStart',
        {
          task: task2.id,
          from: 'term_coord',
          on: 'legacy-box',
          retryOf: ready2.dispatchId,
          agent: 'claude'
        },
        mutation('req_legacy_6')
      )
    )
    expect(receiptMissing).toMatchObject({
      state: 'failed',
      lastError: expect.stringMatching(/no longer exists.*--worktree/)
    })
    expect(String(receiptMissing.lastError)).not.toMatch(
      /no effects were applied|nothing was started/i
    )
  })

  it('resolves the live renamed server name through a real runtime-bound method call', async () => {
    const db = new OrchestrationDb(':memory:')
    activeDb = db
    const runtime = new OrcaRuntimeService(null, undefined, {
      orchestrationEnvironmentTransport: {
        resolve: async () => ({
          environmentId: 'env_renamed',
          name: 'studio-renamed',
          peerFingerprint: 'fp_renamed'
        }),
        call: async () => {
          throw new Error('unexpected remote call')
        }
      }
    })
    runtime.setOrchestrationDb(db)
    const run = db.createRun({
      objective: 'Renamed server refusal test',
      coordinatorHandle: 'term_coord',
      coordinatorPaneKey
    })
    const link = openRemoteRunLink(
      db,
      run.id,
      { environmentId: 'env_renamed', name: 'old-server-name', peerFingerprint: 'fp_renamed' },
      () => {}
    )
    const { task } = reserveRemotePlacement(db, {
      link,
      taskId: 'task_renamed_1',
      requestKey: 'req_renamed_1',
      creator: { kind: 'terminal', handle: 'term_coord', paneKey: coordinatorPaneKey },
      create: { spec: 'remote task' }
    })
    recordRemoteStart(db, {
      conversationId: link.conversation_id,
      taskId: task.id,
      dispatchId: 'ctx_remote_renamed',
      requestKey: 'req_renamed_1',
      worktreeId: WORKER_WORKSPACE
    })

    // Calls the real OrcaRuntimeService.prototype.resolveOrchestrationWorkerServer (not a spy);
    // a detached call loses `this`, swallows the TypeError, and falls back to 'old-server-name'.
    await expect(
      withRetryWorkerLaunchDefaults(runtime, db, task.id, {
        retryOf: 'ctx_remote_renamed',
        agent: 'claude'
      })
    ).rejects.toMatchObject({
      code: 'invalid_argument',
      message: expect.stringMatching(/studio-renamed.*--on 'studio-renamed'.*--worktree/)
    })
  })
})
