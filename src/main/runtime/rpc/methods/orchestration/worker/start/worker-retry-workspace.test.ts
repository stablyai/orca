import { afterEach, describe, expect, it, vi } from 'vitest'
import { ORCHESTRATION_WORKER_LAUNCH_HANDLER } from '../../../../../../../cli/orchestration/workers/worker-launch-handler'
import type { RuntimeClient } from '../../../../../../../cli/runtime/client'
import { RuntimeClientError } from '../../../../../../../cli/runtime/connection/types'
import {
  ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY,
  ORCHESTRATION_REMOTE_OWNED_WORKERS_RUNTIME_CAPABILITY,
  ORCHESTRATION_WORKER_LAUNCH_PREFERENCES_RUNTIME_CAPABILITY
} from '../../../../../../../shared/orchestration/orchestration-runtime-capabilities'
import { WorkerStartParams } from '../../../../../../../shared/rpc-contract/orchestration/orchestration-worker-start-params'
import { peerCoordinatorCaller } from '../../../../../orchestration/addressing/orchestration-caller-identity'
import { getRemoteDispatch } from '../../../../../orchestration/db/remote-owned/remote-dispatch-records'
import { importRemoteOwnedItem } from '../../../../../orchestration/db/remote-owned/remote-owned-import'
import { remoteServerPin } from '../../../../../orchestration/db/remote-owned/remote-run-links'
import { startRemoteOwnedWorker } from '../../../../../orchestration/federation/remote-owned/remote-owned-start'
import { OrchestrationError } from '../../../../../orchestration/orchestration-error'
import { eraseRpcMethods, isStreamingMethod, type RpcContext } from '../../../../core'
import { ORCHESTRATION_METHODS } from '../../orchestration'
import { startWorker } from '../worker-start-method'
import {
  coordinatorPaneKey,
  createWorkerReleaseFixture,
  isStartReceipt,
  type WorkerReleaseFixture
} from '../release/worker-release.test-fixture'

const COORDINATOR_WORKSPACE = 'folder:coord-home'
const WORKER_WORKSPACE = '32a0226d-0000-4000-8000-000000000001::/workspaces/orca/feature-wt'
const OTHER_WORKSPACE = '32a0226d-0000-4000-8000-000000000002::/workspaces/orca/other-branch'
const TERMINAL_WORKSPACE = '32a0226d-0000-4000-8000-000000000003::/workspaces/orca/terminal-wt'

function createRetryWorkspaceFixture() {
  const base: WorkerReleaseFixture = createWorkerReleaseFixture()
  const { db, runtime, activeRunId } = base
  const existingWorkspaces = new Map<string, { id: string; repoId: string }>([
    [COORDINATOR_WORKSPACE, { id: COORDINATOR_WORKSPACE, repoId: 'folder-repo' }],
    [WORKER_WORKSPACE, { id: WORKER_WORKSPACE, repoId: 'repo-orca' }],
    [OTHER_WORKSPACE, { id: OTHER_WORKSPACE, repoId: 'repo-orca' }],
    [TERMINAL_WORKSPACE, { id: TERMINAL_WORKSPACE, repoId: 'repo-orca' }]
  ])
  let seq = 0

  vi.spyOn(runtime, 'showTerminal').mockImplementation(async (handle) => {
    if (handle === 'term_coord') {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: worker start reads only handle, worktreeId, status.
      return { handle, worktreeId: COORDINATOR_WORKSPACE, status: 'running' } as never
    }
    if (handle === 'term_existing_agent') {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: worker start reads only handle, worktreeId, status.
      return { handle, worktreeId: TERMINAL_WORKSPACE, status: 'running' } as never
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: worker start reads only handle, worktreeId, status.
    return { handle, worktreeId: WORKER_WORKSPACE, status: 'running' } as never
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
    return {
      handle: `term_worker_${seq}`,
      worktreeId: key,
      title: options?.title ?? 'worker'
    }
  })

  vi.spyOn(runtime, 'getTerminalPaneKey').mockImplementation((handle) => {
    if (handle === 'term_coord') {
      return coordinatorPaneKey
    }
    if (handle === 'term_existing_agent') {
      return 'tab_existing_agent:cccccccc-cccc-4ccc-8ccc-cccccccccccc'
    }
    const match = /^term_worker_(\d+)$/.exec(handle)
    return match ? `tab_worker_${match[1]}:bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb` : null
  })

  vi.spyOn(runtime, 'getTerminalProcessIncarnation').mockImplementation((handle) => {
    if (handle === 'term_existing_agent') {
      return 'pty-existing-agent:22222222-2222-4222-8222-222222222222'
    }
    const match = /^term_worker_(\d+)$/.exec(handle)
    return match ? `pty-worker-${match[1]}:11111111-1111-4111-8111-111111111111` : null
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
    if (name === 'status.get') {
      return {
        runtimeId: 'rt_test',
        capabilities: [
          ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY,
          ORCHESTRATION_WORKER_LAUNCH_PREFERENCES_RUNTIME_CAPABILITY
        ]
      }
    }
    const method = eraseRpcMethods(ORCHESTRATION_METHODS).find(
      (candidate) => candidate.name === name
    )
    if (!method || isStreamingMethod(method)) {
      throw new Error(`Method not found: ${name}`)
    }
    return method.handler(method.params ? method.params.parse(params) : undefined, ctx)
  }

  /** Drives the real CLI `orchestration worker-start` handler into the real RPC method handler. */
  async function runCliWorkerStart(flagEntries: [string, string | boolean][]) {
    const output = vi.spyOn(console, 'log').mockImplementation(() => {})
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the CLI worker-start handler calls only client.call.
    const client = {
      call: async (method: string, params?: Record<string, unknown>) => {
        try {
          const result = await callRpc(method, params ?? {})
          return { result, meta: { runtimeId: 'rt_test' } }
        } catch (error) {
          if (error instanceof OrchestrationError) {
            throw new RuntimeClientError(error.code, error.message, error.data)
          }
          throw error
        }
      }
    } as unknown as RuntimeClient
    const flags = new Map<string, string | boolean>([
      ['from', 'term_coord'],
      ['full', true],
      ...flagEntries
    ])
    try {
      await ORCHESTRATION_WORKER_LAUNCH_HANDLER['orchestration worker-start']({
        flags,
        client,
        cwd: '/tmp',
        json: true
      })
      const printed = output.mock.calls.at(-1)?.[0]
      if (typeof printed !== 'string') {
        return undefined
      }
      const parsed: unknown = JSON.parse(printed)
      return parsed && typeof parsed === 'object' && 'result' in parsed ? parsed.result : undefined
    } finally {
      output.mockRestore()
    }
  }

  async function startFailedWorkerInWorkspace(
    workspaceId: string = WORKER_WORKSPACE
  ): Promise<{ taskId: string; dispatchId: string }> {
    const task = db.createTask({ spec: 'fix the bug in feature worktree', runId: activeRunId })
    const started = await runCliWorkerStart([
      ['task', task.id],
      ['worktree', `id:${workspaceId}`],
      ['agent', 'codex']
    ])
    if (!isStartReceipt(started)) {
      throw new Error('expected start receipt from CLI handler')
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
    runCliWorkerStart,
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

  it('reuses the retried dispatch workspace when --worktree is omitted through CLI -> RPC', async () => {
    const { db, runtime, runCliWorkerStart, startFailedWorkerInWorkspace } =
      createRetryWorkspaceFixture()
    activeDb = db
    const first = await startFailedWorkerInWorkspace(WORKER_WORKSPACE)

    const retried = await runCliWorkerStart([
      ['task', first.taskId],
      ['retry-of', first.dispatchId],
      ['agent', 'claude']
    ])

    expect(isStartReceipt(retried)).toBe(true)
    if (!isStartReceipt(retried)) {
      return
    }
    expect(retried.state).toBe('ready')
    expect(vi.mocked(runtime.createTerminal).mock.calls[1]?.[0]).toBe(`id:${WORKER_WORKSPACE}`)
    expect(db.getWorkerDispatch(retried.dispatchId)?.worktree_id).toBe(WORKER_WORKSPACE)
  })

  it('lets an explicit --worktree override the retried dispatch workspace', async () => {
    const { db, runtime, runCliWorkerStart, startFailedWorkerInWorkspace } =
      createRetryWorkspaceFixture()
    activeDb = db
    const first = await startFailedWorkerInWorkspace(WORKER_WORKSPACE)

    const retried = await runCliWorkerStart([
      ['task', first.taskId],
      ['retry-of', first.dispatchId],
      ['worktree', `id:${OTHER_WORKSPACE}`],
      ['agent', 'claude']
    ])

    expect(isStartReceipt(retried)).toBe(true)
    if (!isStartReceipt(retried)) {
      return
    }
    expect(retried.state).toBe('ready')
    expect(vi.mocked(runtime.createTerminal).mock.calls[1]?.[0]).toBe(`id:${OTHER_WORKSPACE}`)
    expect(db.getWorkerDispatch(retried.dispatchId)?.worktree_id).toBe(OTHER_WORKSPACE)
  })

  it('fails with a clear error asking for --worktree when the original workspace no longer exists', async () => {
    const { db, runtime, existingWorkspaces, runCliWorkerStart, startFailedWorkerInWorkspace } =
      createRetryWorkspaceFixture()
    activeDb = db
    const first = await startFailedWorkerInWorkspace(WORKER_WORKSPACE)
    existingWorkspaces.delete(WORKER_WORKSPACE)

    await expect(
      runCliWorkerStart([
        ['task', first.taskId],
        ['retry-of', first.dispatchId],
        ['agent', 'claude']
      ])
    ).rejects.toMatchObject({
      code: 'worker_workspace_gone',
      message: expect.stringContaining('--worktree')
    })
    // Must not fall back to the coordinator's current workspace or create a second terminal.
    expect(runtime.createTerminal).toHaveBeenCalledTimes(1)
  })

  it('keeps non-retry worker-start with no --worktree in the coordinator current workspace', async () => {
    const { db, runtime, activeRunId, runCliWorkerStart } = createRetryWorkspaceFixture()
    activeDb = db
    const task = db.createTask({ spec: 'fresh non-retry task', runId: activeRunId })

    const started = await runCliWorkerStart([
      ['task', task.id],
      ['agent', 'codex']
    ])

    expect(isStartReceipt(started)).toBe(true)
    if (!isStartReceipt(started)) {
      return
    }
    expect(started.state).toBe('ready')
    expect(vi.mocked(runtime.createTerminal).mock.calls[0]?.[0]).toBe(`id:${COORDINATOR_WORKSPACE}`)
    expect(db.getWorkerDispatch(started.dispatchId)?.worktree_id).toBe(COORDINATOR_WORKSPACE)
  })

  it('keeps --terminal behavior when --retry-of and --terminal are used without --worktree', async () => {
    const { db, runCliWorkerStart, startFailedWorkerInWorkspace } = createRetryWorkspaceFixture()
    activeDb = db
    const first = await startFailedWorkerInWorkspace(WORKER_WORKSPACE)

    const retried = await runCliWorkerStart([
      ['task', first.taskId],
      ['retry-of', first.dispatchId],
      ['terminal', 'term_existing_agent']
    ])

    expect(isStartReceipt(retried)).toBe(true)
    if (!isStartReceipt(retried)) {
      return
    }
    expect(retried.state).toBe('ready')
    expect(db.getWorkerDispatch(retried.dispatchId)?.worktree_id).toBe(TERMINAL_WORKSPACE)
  })

  it('reuses the remote worker workspace when retrying --on <server> without --worktree', async () => {
    const home = createWorkerReleaseFixture()
    const server = createWorkerReleaseFixture()
    activeDb = home.db
    const remoteWorkspaces = new Map<string, { id: string; repoId: string }>([
      [WORKER_WORKSPACE, { id: WORKER_WORKSPACE, repoId: 'repo-remote' }]
    ])
    const remoteServer = {
      environmentId: 'env_remote',
      name: 'remote-box',
      peerFingerprint: 'fp_remote',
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
      vi.spyOn(home.runtime, 'resolveOrchestrationWorkerServer').mockResolvedValue(remoteServer)
      vi.spyOn(home.runtime, 'callOrchestrationWorkerServer').mockImplementation(
        async (_env, method, payload, _timeout, meta) => {
          if (method === 'status.get') {
            return {
              runtimeId: 'rt_remote',
              capabilities: [
                ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY,
                ORCHESTRATION_REMOTE_OWNED_WORKERS_RUNTIME_CAPABILITY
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
          on: 'remote-box',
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
      const conversationId = getRemoteDispatch(home.db, first.dispatchId)!.conversation_id
      stopRemoteAttempt(first.dispatchId)

      const retried = await startRemoteOwnedWorker(
        home.runtime,
        WorkerStartParams.parse({
          from: 'term_coord',
          on: 'remote-box',
          task: first.taskId,
          retryOf: first.dispatchId,
          agent: 'claude'
        }),
        { runtime: home.runtime },
        'req_remote_2'
      )
      expect(isStartReceipt(retried)).toBe(true)
      if (!isStartReceipt(retried)) {
        return
      }
      expect(retried.state).toBe('ready')
      expect(server.db.getWorkerDispatch(retried.dispatchId)?.worktree_id).toBe(WORKER_WORKSPACE)

      // Also verify peer-side resolution when home has no cached worktree_id for the remote attempt.
      stopRemoteAttempt(retried.dispatchId)
      home.db.db
        .prepare('UPDATE remote_dispatches SET worktree_id = NULL WHERE dispatch_id = ?')
        .run(retried.dispatchId)
      const peerResolved = await startRemoteOwnedWorker(
        home.runtime,
        WorkerStartParams.parse({
          from: 'term_coord',
          on: 'remote-box',
          task: first.taskId,
          retryOf: retried.dispatchId,
          agent: 'claude'
        }),
        { runtime: home.runtime },
        'req_remote_3'
      )
      expect(isStartReceipt(peerResolved)).toBe(true)
      if (!isStartReceipt(peerResolved)) {
        return
      }
      expect(peerResolved.state).toBe('ready')
      expect(server.db.getWorkerDispatch(peerResolved.dispatchId)?.worktree_id).toBe(
        WORKER_WORKSPACE
      )

      // Now delete the remote workspace and verify retry fails clearly asking for --worktree.
      stopRemoteAttempt(peerResolved.dispatchId)
      remoteWorkspaces.delete(WORKER_WORKSPACE)

      await expect(
        startRemoteOwnedWorker(
          home.runtime,
          WorkerStartParams.parse({
            from: 'term_coord',
            on: 'remote-box',
            task: first.taskId,
            retryOf: peerResolved.dispatchId,
            agent: 'claude'
          }),
          { runtime: home.runtime },
          'req_remote_4'
        )
      ).rejects.toMatchObject({
        code: 'worker_workspace_gone',
        message: expect.stringContaining('--worktree')
      })
    } finally {
      server.db.close()
    }
  })
})
