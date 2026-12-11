import { randomUUID } from 'node:crypto'
import { expect, onTestFinished, vi } from 'vitest'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import {
  ORCHESTRATION_CONTRACT_VERSION,
  ORCHESTRATION_PEER_BOT_MAIL_RUNTIME_CAPABILITY,
  ORCHESTRATION_PEER_MAIL_RUNTIME_CAPABILITY
} from '../../shared/orchestration/orchestration-runtime-capabilities'
import { OrcaRuntimeService } from '../runtime/orca-runtime'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { RpcDispatcher } from '../runtime/rpc/dispatcher'
import { ORCHESTRATION_METHODS } from '../runtime/rpc/methods/orchestration/orchestration'
import { makeTestBot } from './bot.test-fixture'
import { ROUTE_CONFIG, setup } from './bot-group-routing.test-fixture'

export async function setupPairedRouting(beforeCapabilities?: () => Promise<void>) {
  const remoteDb = new OrchestrationDb(':memory:')
  onTestFinished(() => remoteDb.close())
  const remoteRuntime = new OrcaRuntimeService(null)
  remoteRuntime.setOrchestrationDb(remoteDb)
  const homeId = '11111111-1111-4111-8111-111111111111'
  const peerBot = makeTestBot({
    id: 'release-peer',
    name: 'Peer',
    agent: 'codex',
    chatSessionId: homeId
  })
  vi.spyOn(remoteRuntime.bots, 'list').mockReturnValue([peerBot])
  vi.spyOn(remoteRuntime.bots, 'enabled').mockReturnValue(true)
  vi.spyOn(remoteRuntime, 'ensureStructuredAgentSessionHost').mockResolvedValue(undefined)
  vi.spyOn(remoteRuntime, 'publishStructuredAgentSessionTab').mockResolvedValue()
  vi.spyOn(remoteRuntime, 'notifyMessageArrived').mockImplementation(() => {})
  const remote = new RpcDispatcher({ runtime: remoteRuntime, methods: ORCHESTRATION_METHODS })
  const firstReceived = Promise.withResolvers<void>()
  const replyFirst = Promise.withResolvers<void>()
  onTestFinished(() => {
    replyFirst.resolve()
    vi.restoreAllMocks()
  })
  const peerRequests: unknown[] = []
  const environmentId = 'release-box'
  const callOrchestrationWorkerServer = async (
    _environment: string,
    method: string,
    params: unknown
  ) => {
    if (method === 'bots.roster') {
      return {
        bots: [
          {
            id: peerBot.id,
            name: peerBot.name,
            agent: peerBot.agent,
            paused: peerBot.paused,
            specialty: null,
            linked: []
          }
        ]
      }
    }
    if (method === 'status.get') {
      await beforeCapabilities?.()
      return {
        capabilities: [
          ORCHESTRATION_PEER_MAIL_RUNTIME_CAPABILITY,
          ORCHESTRATION_PEER_BOT_MAIL_RUNTIME_CAPABILITY
        ]
      }
    }
    expect(method).toBe('orchestration.peerMailDeliver')
    peerRequests.push(params)
    const response = await remote.dispatch(
      {
        id: randomUUID(),
        authToken: 'test-token',
        method,
        params,
        orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION
      },
      {
        clientKind: 'runtime',
        pairedDeviceId: 'test-device',
        authenticatedCallerFingerprint: 'origin'
      }
    )
    if (peerRequests.length === 1) {
      firstReceived.resolve()
      await replyFirst.promise
    }
    if (!response.ok) {
      throw new Error(response.error.message)
    }
    return response.result
  }
  const host = await setup(
    {
      autoRouting: ROUTE_CONFIG,
      remoteMembers: [
        {
          botId: peerBot.id,
          name: peerBot.name,
          avatar: null,
          agent: peerBot.agent,
          environmentId,
          chatSessionId: homeId,
          joinedAfter: 0,
          computer: 'Release box'
        }
      ]
    },
    {
      readMachineName: () => 'Local machine',
      listOrchestrationWorkerServers: async () => [{ environmentId, name: 'Release box' }],
      resolveOrchestrationWorkerServer: async () => ({
        environmentId,
        name: 'Release box',
        homePeerFingerprint: 'origin',
        peerFingerprint: 'peer'
      }),
      callOrchestrationWorkerServer,
      ensureOrchestrationPeerMailRelay() {}
    }
  )
  await host.attach(homeId, folderWorkspaceKey(peerBot.folderWorkspaceId))
  return { host, remoteDb, homeId, peerRequests, firstReceived, replyFirst }
}
