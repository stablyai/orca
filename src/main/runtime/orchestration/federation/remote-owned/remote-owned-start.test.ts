import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../../db/orchestration-db'
import { listLiveRemoteRunLinkEnvironments } from '../../db/remote-owned/remote-run-links'
import { getRemoteDispatch } from '../../db/remote-owned/remote-dispatch-records'
import {
  ORCHESTRATION_CHAT_LINEAGE_RUNTIME_CAPABILITY,
  ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY,
  ORCHESTRATION_FEDERATION_RUNTIME_CAPABILITY,
  ORCHESTRATION_REMOTE_OWNED_WORKERS_RUNTIME_CAPABILITY,
  ORCHESTRATION_WORKER_SURFACE_PERMISSION_RUNTIME_CAPABILITY
} from '../../../../../shared/orchestration/orchestration-runtime-capabilities'
import {
  installAgentPolicy,
  managedAgentPolicy
} from '../../../../../shared/orca-profiles/managed-device-policy'
import { WorkerStartParams } from '../../../../../shared/rpc-contract/orchestration/orchestration-worker-start-params'
import { eraseRpcMethods } from '../../../rpc/core'
import {
  ORCHESTRATION_WORKER_START_METHODS,
  startWorker
} from '../../../rpc/methods/orchestration/worker/worker-start-method'
import { routeRemoteOwnedCall } from './remote-owned-route'
import {
  createWorkerReleaseFixture,
  type WorkerReleaseFixture
} from '../../../rpc/methods/orchestration/worker/release/worker-release.test-fixture'
import { startsInChatLineage } from '../../../rpc/methods/orchestration/worker/start/worker-chat-lineage'
import {
  forwardedChatLineage,
  serverStartOptions,
  startRemoteOwnedWorker
} from './remote-owned-start'

type Runtime = Parameters<typeof forwardedChatLineage>[0]
type Params = Parameters<typeof forwardedChatLineage>[2]
type Caller = Parameters<typeof forwardedChatLineage>[3]

const server = { environmentId: 'env-1', name: 'server', peerFingerprint: 'peer-1' }
// No --from: the creator resolves to none, so only the flag itself could make this a lineage.
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the lineage read and the option filter read only these fields.
const params = { spec: 'work', on: 'server', chatLineage: true } as Params

/** Reads the agent-home list and answers the server's status probe; nothing else of the runtime. */
function runtimeWith(serverCapabilities: string[]): Runtime {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the lineage read and the capability probe use only these members.
  return {
    bots: { list: () => [{ folderWorkspaceId: 'home-1' }] },
    callOrchestrationWorkerServer: async () => ({
      runtimeId: 'server-runtime',
      capabilities: serverCapabilities
    })
  } as unknown as Runtime
}

function session(workspaceId: string): Caller {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: membership reads only the session's workspace.
  return { sessionId: 'session-1', workspaceId } as unknown as Caller
}

describe('explicit worker launch choices', () => {
  let home: WorkerReleaseFixture
  const start = {
    from: 'term_coord',
    spec: 'work',
    on: server.name,
    worktree: 'id:remote',
    agent: 'claude'
  }
  const mutation = {
    callerFingerprint: 'caller',
    requestId: 'req_start',
    method: 'orchestration.workerStart',
    payloadHash: 'hash_start'
  }

  beforeEach(() => {
    home = createWorkerReleaseFixture()
    vi.spyOn(home.runtime, 'resolveOrchestrationWorkerServer').mockResolvedValue({
      ...server,
      homePeerFingerprint: 'home',
      pairingRevision: 1
    })
  })
  afterEach(() => {
    home.db.close()
    vi.restoreAllMocks()
  })

  function connect(capabilities: string[]) {
    const sent: { method: string; payload: unknown }[] = []
    vi.spyOn(home.runtime, 'callOrchestrationWorkerServer').mockImplementation(
      async (_id, method, payload) => {
        if (method === 'status.get') {
          return {
            runtimeId: 'server-runtime',
            capabilities: [ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY, ...capabilities]
          }
        }
        sent.push({ method, payload })
        return { state: 'ready', dispatchId: 'dsh_remote' }
      }
    )
    return sent
  }

  it('refuses managed --on starts before server discovery, probes or database writes', async () => {
    const { runtime, db } = home
    connect([ORCHESTRATION_REMOTE_OWNED_WORKERS_RUNTIME_CAPABILITY])
    const input = WorkerStartParams.parse(start)
    const method = eraseRpcMethods(ORCHESTRATION_WORKER_START_METHODS)[0]!
    const request = { id: 'r1', authToken: '', method: method.name, params: input }
    const changes = db.db.prepare('SELECT total_changes() AS n')
    const before = changes.get()
    const previous = managedAgentPolicy
    installAgentPolicy({
      allowedAgents: ['claude'],
      allowedPermissionModes: ['ask'],
      defaultPermissionMode: 'ask'
    })
    try {
      const refusal = { code: 'invalid_argument', data: { effectsApplied: false } }
      await expect(
        startRemoteOwnedWorker(runtime, input, { runtime }, mutation.requestId)
      ).rejects.toMatchObject(refusal)
      await expect(
        routeRemoteOwnedCall(runtime, method, request, input, { runtime })
      ).rejects.toMatchObject(refusal)
      expect(runtime.resolveOrchestrationWorkerServer).not.toHaveBeenCalled()
      expect(runtime.callOrchestrationWorkerServer).not.toHaveBeenCalled()
      expect(changes.get()).toEqual(before)
    } finally {
      installAgentPolicy(previous)
    }
  })

  it.each(['remote-owned', 'legacy'])(
    'rejects unsupported %s choices before reserving or sending work',
    async (route) => {
      const { runtime, db } = home
      const sent = connect([
        route === 'remote-owned'
          ? ORCHESTRATION_REMOTE_OWNED_WORKERS_RUNTIME_CAPABILITY
          : ORCHESTRATION_FEDERATION_RUNTIME_CAPABILITY
      ])
      for (const choice of [
        { surface: 'chat' },
        { surface: 'terminal' },
        { permissionMode: 'ask' }
      ]) {
        const input = WorkerStartParams.parse({ ...start, ...choice })
        const result =
          route === 'remote-owned'
            ? startRemoteOwnedWorker(runtime, input, { runtime }, mutation.requestId)
            : startWorker(input, { runtime, orchestrationMutation: mutation })
        await expect(result).rejects.toMatchObject({
          code: 'incompatible_runtime',
          data: { effectsApplied: false }
        })
      }
      expect(sent).toEqual([])
      expect(listLiveRemoteRunLinkEnvironments(db)).toEqual([])
      expect(db.listTasks()).toEqual([])
      expect(db.db.prepare('SELECT count(*) AS n FROM dispatch_contexts').get()).toEqual({ n: 0 })
    }
  )

  it('delivers both choices to a capable worker owner and records its dispatch', async () => {
    const { runtime, db } = home
    vi.spyOn(runtime, 'ensureOrchestrationFederationRelay').mockImplementation(() => {})
    const sent = connect([
      ORCHESTRATION_REMOTE_OWNED_WORKERS_RUNTIME_CAPABILITY,
      ORCHESTRATION_WORKER_SURFACE_PERMISSION_RUNTIME_CAPABILITY
    ])
    const input = WorkerStartParams.parse({ ...start, surface: 'chat', permissionMode: 'ask' })
    await startRemoteOwnedWorker(runtime, input, { runtime }, mutation.requestId)
    expect(sent).toMatchObject([
      { method: 'orchestration.workerStart', payload: { surface: 'chat', permissionMode: 'ask' } }
    ])
    expect(getRemoteDispatch(db, 'dsh_remote')).toMatchObject({
      environment_id: server.environmentId
    })
  })

  it('refuses launch choices on a reused terminal through direct RPC', async () => {
    for (const choice of [{ surface: 'terminal' }, { permissionMode: 'ask' }]) {
      await expect(
        home.call('orchestration.workerStart', {
          from: 'term_coord',
          spec: 'reuse',
          terminal: 'term_worker',
          ...choice
        })
      ).rejects.toMatchObject({ code: 'invalid_argument', data: { effectsApplied: false } })
    }
    expect(home.db.listTasks()).toEqual([])
  })
})

describe('a chat-lineage start on a paired server', () => {
  let db: OrchestrationDb
  beforeEach(() => {
    db = new OrchestrationDb(':memory:')
  })
  afterEach(() => db.close())

  it('carries the lineage only to a server that takes it, and only for a lineage caller', async () => {
    const home = session('folder:home-1')
    const takes = runtimeWith([ORCHESTRATION_CHAT_LINEAGE_RUNTIME_CAPABILITY])
    expect(await forwardedChatLineage(takes, db, params, home, server)).toEqual({
      chatLineage: true
    })
    expect(await forwardedChatLineage(runtimeWith([]), db, params, home, server)).toEqual({})
    // A caller outside any lineage cannot claim one by sending the flag itself.
    const elsewhere = session('folder:elsewhere')
    expect(await forwardedChatLineage(takes, db, params, elsewhere, server)).toEqual({})
    expect(serverStartOptions(params)).not.toHaveProperty('chatLineage')
    expect(serverStartOptions(params)).toMatchObject({ spec: 'work' })
  })

  it('is honoured on the server only from the paired Orca coordinating the Run', () => {
    const runtime = runtimeWith([])
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the caller kind is read for a paired claim.
    const peer = { kind: 'peer' } as Caller
    const claim = { chatLineage: true } as const
    expect(startsInChatLineage(runtime, db, claim, peer)).toBe(true)
    expect(startsInChatLineage(runtime, db, claim, session('folder:elsewhere'))).toBe(false)
    expect(startsInChatLineage(runtime, db, {}, peer)).toBe(false)
  })
})
