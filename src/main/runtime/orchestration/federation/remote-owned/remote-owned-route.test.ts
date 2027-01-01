import {
  createOrcaSessionId,
  formatOrcaSessionAddress
} from '#shared/agent-session/identity/orca-session-address'
import type { OrchestrationSessionCaller } from '../../addressing/orchestration-caller-identity'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ORCHESTRATION_REMOTE_OWNED_WORKERS_RUNTIME_CAPABILITY } from '#shared/orchestration/orchestration-runtime-capabilities'
import { BotItemsStore } from '../../../../bots/items/bot-items-store'
import { OrchestrationDb } from '../../db/orchestration-db'
import { getRemoteDispatch } from '../../db/remote-owned/remote-dispatch-records'
import { getRemotePlacement } from '../../db/remote-owned/remote-placement-hold'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import { eraseRpcMethods, type RpcContext } from '../../../rpc/core'
import { ORCHESTRATION_WORKER_START_METHODS } from '../../../rpc/methods/orchestration/worker/worker-start-method'
import type { OrchestrationWorkerServer } from '../environment-transport'
import { routeRemoteOwnedCall } from './remote-owned-route'

vi.mock('../../../rpc/methods/bots/items/items-caller', () => ({
  itemsWriter: () => ({ bot: { id: 'bot-1', codeWorkTip: 'shown' } })
}))

const sessionId = createOrcaSessionId(() => 'd1894eb1-96b9-4f1c-9bbe-98e4e551e04e')
const caller: OrchestrationSessionCaller = {
  address: formatOrcaSessionAddress(sessionId),
  terminalHandle: null,
  paneKey: null,
  orcaSessionId: sessionId,
  sessionId,
  workspaceId: 'folder:home-1'
}

const SERVER: OrchestrationWorkerServer = {
  environmentId: 'env_studio',
  name: 'Mac Studio',
  peerFingerprint: 'fp_studio',
  homePeerFingerprint: 'fp_home',
  pairingRevision: 1
}

describe('worker-start --item --on', () => {
  let db: OrchestrationDb
  let itemsStore: BotItemsStore
  let openUid: string
  let closedUid: string
  const resolveServer = vi.fn(async () => SERVER)
  const callServer = vi.fn()

  function makeRuntime(): OrcaRuntimeService {
    const remote = {
      byNumber: async (n: number) => itemsStore.byNumber(n),
      get: async (uid: string) => itemsStore.get(uid),
      links: async (uid: string) => itemsStore.links(uid)
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this path reads only the stubbed members.
    return {
      getRuntimeId: () => 'runtime_home',
      readMachineName: () => 'home',
      cancelMessageWaiters: () => {},
      notifyMessageArrived: () => {},
      getExternalConversationSeam: () => undefined,
      getTerminalPaneKey: () => null,
      getTerminalAuthority: () => undefined,
      bots: { assertEnabled: () => {}, list: () => [] },
      parts: {
        bots: {
          records: { assertEnabled: () => {}, list: () => [] },
          getConnectorCloud: () => null,
          botItems: { store: () => remote, owningChat: () => ({ title: 'Home' }) },
          getExternalConversationSeam: () => undefined
        },
        host: {
          requireStore: () => ({ getSettings: () => null }),
          readMachineName: () => 'home',
          getRuntimeId: () => 'runtime_home'
        },
        projects: {},
        orchestration: {
          getOrchestrationDb: () => db,
          resolveOrchestrationWorkerServer: resolveServer,
          callOrchestrationWorkerServer: callServer,
          ensureOrchestrationFederationRelay: () => {},
          cancelMessageWaiters: () => {}
        }
      },
      botItems: { store: () => remote, owningChat: () => ({ title: 'Home' }) }
    } as unknown as OrcaRuntimeService
  }

  beforeEach(() => {
    db = new OrchestrationDb(':memory:')
    itemsStore = BotItemsStore.open(':memory:')
    const actor = { kind: 'bot', botId: 'bot-1', chatId: 'chat-1' } as const
    openUid = itemsStore.add(
      {
        ownerBotId: 'bot-1',
        chatId: 'chat-1',
        source: { kind: 'home', title: 'Home' },
        title: 'Build on Studio',
        status: 'planned',
        links: []
      },
      actor
    ).uid
    closedUid = itemsStore.add(
      {
        ownerBotId: 'bot-1',
        chatId: 'chat-1',
        source: { kind: 'home', title: 'Home' },
        title: 'Already done',
        status: 'working',
        links: []
      },
      actor
    ).uid
    itemsStore.close(closedUid, 'done', undefined, actor)
    resolveServer.mockReset().mockResolvedValue(SERVER)
    callServer.mockReset()
  })

  afterEach(() => {
    itemsStore.dispose()
    db.close()
  })

  it('routes to the paired server, strips origin on the wire, records origin_ref locally, and returns linkedItem', async () => {
    callServer.mockImplementation(async (_envId: string, method: string) => {
      if (method === 'status.get') {
        return {
          runtimeId: 'runtime_studio',
          capabilities: [ORCHESTRATION_REMOTE_OWNED_WORKERS_RUNTIME_CAPABILITY]
        }
      }
      if (method === 'orchestration.workerStart') {
        return {
          dispatchId: 'ctx_remote_item_1',
          run: { id: 'run_peer_1' },
          agent: 'codex',
          state: 'ready'
        }
      }
      throw new Error(`unexpected method ${method}`)
    })
    const runtime = makeRuntime()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: local bot session caller.
    const ctx = {
      runtime,
      orchestrationCaller: caller
    } as unknown as RpcContext
    const params = {
      from: caller.address,
      objective: 'Validate a remote worker on Studio',
      spec: 'run tests on Studio',
      on: 'Mac Studio',
      worktree: 'id:repo::/wt',
      agent: 'codex',
      origin: 'bot-item:1'
    }

    const routed = await routeRemoteOwnedCall(
      runtime,
      eraseRpcMethods(ORCHESTRATION_WORKER_START_METHODS)[0]!,
      {
        id: 'r1',
        authToken: '',
        method: 'orchestration.workerStart',
        params,
        orchestrationRequestId: 'req_item_remote'
      },
      params,
      ctx
    )

    expect(routed.handled).toBe(true)
    if (!routed.handled) {
      throw new Error('expected handled')
    }
    expect(routed.result).toMatchObject({
      dispatchId: 'ctx_remote_item_1',
      linkedItem: { number: 1, title: 'Build on Studio', chatTitle: 'Home' }
    })
    const startCall = callServer.mock.calls.find(
      ([, method]) => method === 'orchestration.workerStart'
    )
    expect(startCall).toBeDefined()
    expect(startCall?.[2]).not.toHaveProperty('origin')

    const remote = getRemoteDispatch(db, 'ctx_remote_item_1')
    expect(remote?.origin_ref).toBe(`bot-item:${openUid}`)
    expect(getRemotePlacement(db, remote!.task_id)?.origin_ref).toBe(`bot-item:${openUid}`)
  })

  it('refuses a closed item before sending workerStart to the paired server', async () => {
    callServer.mockImplementation(async (_envId: string, method: string) => {
      if (method === 'status.get') {
        return {
          runtimeId: 'runtime_studio',
          capabilities: [ORCHESTRATION_REMOTE_OWNED_WORKERS_RUNTIME_CAPABILITY]
        }
      }
      throw new Error(`unexpected method ${method}`)
    })
    const runtime = makeRuntime()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: local bot session caller.
    const ctx = {
      runtime,
      orchestrationCaller: caller
    } as unknown as RpcContext
    const params = {
      from: 'term_bot',
      spec: 'work',
      on: 'Mac Studio',
      worktree: 'id:repo::/wt',
      agent: 'codex',
      origin: 'bot-item:2'
    }

    await expect(
      routeRemoteOwnedCall(
        runtime,
        eraseRpcMethods(ORCHESTRATION_WORKER_START_METHODS)[0]!,
        { id: 'r2', authToken: '', method: 'orchestration.workerStart', params },
        params,
        ctx
      )
    ).rejects.toThrow(/is done/)
    expect(
      callServer.mock.calls.filter(([, method]) => method === 'orchestration.workerStart')
    ).toHaveLength(0)
  })

  it('answers the same request again after its item closed, and still refuses a new one', async () => {
    callServer.mockImplementation(async (_envId: string, method: string) =>
      method === 'status.get'
        ? {
            runtimeId: 'runtime_studio',
            capabilities: [ORCHESTRATION_REMOTE_OWNED_WORKERS_RUNTIME_CAPABILITY]
          }
        : { dispatchId: 'ctx_remote_item_1', run: { id: 'run_peer_1' }, state: 'ready' }
    )
    const params = {
      from: caller.address,
      objective: 'Validate a remote worker on Studio',
      spec: 'run tests on Studio',
      on: 'Mac Studio',
      worktree: 'id:repo::/wt',
      agent: 'codex',
      origin: 'bot-item:1'
    }
    const start = (orchestrationRequestId: string) =>
      routeRemoteOwnedCall(
        makeRuntime(),
        eraseRpcMethods(ORCHESTRATION_WORKER_START_METHODS)[0]!,
        {
          id: 'r3',
          authToken: '',
          method: 'orchestration.workerStart',
          params,
          orchestrationRequestId
        },
        params,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: local bot session caller.
        { runtime: makeRuntime(), orchestrationCaller: caller } as unknown as RpcContext
      )
    await start('req_first')
    itemsStore.close(openUid, 'done', undefined, {
      kind: 'bot',
      botId: 'bot-1',
      chatId: 'chat-1'
    })

    expect(await start('req_first')).toMatchObject({
      result: { dispatchId: 'ctx_remote_item_1', linkedItem: { number: 1 } }
    })
    await expect(start('req_second')).rejects.toThrow(/is done/)
  })
})
