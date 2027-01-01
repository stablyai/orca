// @vitest-environment happy-dom
// Guards remote bot offer acceptance capability gating for --no-greeting before bots.offer.reserve.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  BOTS_CREATE_NO_GREETING_RUNTIME_CAPABILITY,
  BOTS_CREATE_RUNTIME_CAPABILITY,
  BOTS_REMOTE_OFFER_ACCEPT_RUNTIME_CAPABILITY
} from '#shared/bot-runtime-capabilities'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '#shared/execution-host/execution-host'
import {
  runtimeEnvironmentStatusFromSnapshot,
  type RuntimeEnvironmentStatus
} from '#shared/remote-runtime/host-status/runtime-host-status'
import type { RuntimeCapability } from '#shared/remote-runtime/protocol/protocol-version'
import type { PublicKnownRuntimeEnvironment } from '#shared/remote-runtime/host-catalog/runtime-environments'
import { useAppStore } from '@/store'
import { acceptBotOffer, botOfferRoutes } from './bot-offer-acceptance'

const rpcCalls: { hostId: string; method: string; params: unknown }[] = []

vi.mock('@/lib/bot-hosts', () => ({
  callBotRpc: vi.fn(async (route: { hostId: string }, method: string, params: unknown) => {
    rpcCalls.push({ hostId: route.hostId, method, params })
    if (method === 'bots.agentChoices') {
      return {
        agents: ['codex'],
        offer: { botsEnabled: true, accountReady: true, nameTaken: false }
      }
    }
    if (method === 'bots.offer.reserve') {
      return {
        reservation: {
          offer: { botId: 'bot-source', offerId: 'offer-1' },
          sourceInstallationId: 'a3726ef1-0613-47a4-831c-ce0764261a9e',
          destinationInstallationId: 'bc7a8696-8465-4f75-b359-2ae9906c08d1',
          attemptId: '11111111-1111-4111-8111-111111111111',
          digest: 'a'.repeat(64)
        }
      }
    }
    if (method === 'bots.offer.create') {
      return {
        reservation: {
          offer: { botId: 'bot-source', offerId: 'offer-1' },
          sourceInstallationId: 'a3726ef1-0613-47a4-831c-ce0764261a9e',
          destinationInstallationId: 'bc7a8696-8465-4f75-b359-2ae9906c08d1',
          attemptId: '11111111-1111-4111-8111-111111111111',
          digest: 'a'.repeat(64)
        },
        result: { state: 'created', botId: 'bot-new' }
      }
    }
    if (method === 'bots.offer.settle') {
      return {
        reservation: {
          offer: { botId: 'bot-source', offerId: 'offer-1' },
          sourceInstallationId: 'a3726ef1-0613-47a4-831c-ce0764261a9e',
          destinationInstallationId: 'bc7a8696-8465-4f75-b359-2ae9906c08d1',
          attemptId: '11111111-1111-4111-8111-111111111111',
          digest: 'a'.repeat(64)
        },
        result: { state: 'created', botId: 'bot-new' }
      }
    }
    throw new Error(`unexpected method: ${method}`)
  })
}))

const ENV_ID = 'env-remote-1'
const SOURCE_INSTALL_ID = 'a3726ef1-0613-47a4-831c-ce0764261a9e'
const DEST_INSTALL_ID = 'bc7a8696-8465-4f75-b359-2ae9906c08d1'

function seedRemoteDestination(capabilities: RuntimeCapability[]) {
  const environment: PublicKnownRuntimeEnvironment = {
    id: ENV_ID,
    name: 'Build Box',
    createdAt: 10,
    updatedAt: 10,
    pairingRevision: 1,
    lastUsedAt: 10,
    runtimeId: 'rt-remote-1',
    endpoints: [
      { id: 'ep-1', kind: 'websocket', label: 'Build Box', endpoint: 'wss://build-box.invalid' }
    ],
    preferredEndpointId: 'ep-1'
  }
  const status: RuntimeEnvironmentStatus = runtimeEnvironmentStatusFromSnapshot({
    environmentId: ENV_ID,
    pairingRevision: 1,
    sequence: 1,
    checkedAt: 100,
    verification: 'verified',
    transport: 'ready',
    status: {
      runtimeId: 'rt-remote-1',
      rendererGraphEpoch: 1,
      graphStatus: 'ready',
      authoritativeWindowId: null,
      liveTabCount: 0,
      liveLeafCount: 0,
      capabilities,
      hostDescriptor: {
        installationId: DEST_INSTALL_ID
      }
    }
  })
  const statuses = new Map<string, RuntimeEnvironmentStatus>([[ENV_ID, status]])
  useAppStore.setState({
    runtimeEnvironments: [environment],
    runtimeStatusByEnvironmentId: statuses
  })
  return { environments: [environment], statuses }
}

describe('acceptBotOffer noGreeting capability gating', () => {
  beforeEach(() => {
    rpcCalls.length = 0
  })

  afterEach(() => {
    useAppStore.setState({
      runtimeEnvironments: [],
      runtimeStatusByEnvironmentId: new Map()
    })
  })

  it('rejects a noGreeting offer BEFORE bots.offer.reserve when the selected destination lacks bots.create-no-greeting.v1', async () => {
    const { environments, statuses } = seedRemoteDestination([
      BOTS_CREATE_RUNTIME_CAPABILITY,
      BOTS_REMOTE_OFFER_ACCEPT_RUNTIME_CAPABILITY
    ])
    const routes = botOfferRoutes(environments, statuses, SOURCE_INSTALL_ID)
    const source = routes.find((route) => route.hostId === LOCAL_EXECUTION_HOST_ID)!
    const destination = routes.find((route) => route.hostId === toRuntimeExecutionHostId(ENV_ID))!

    await expect(
      acceptBotOffer(
        source,
        destination,
        { botId: 'bot-source', offerId: 'offer-1' },
        { name: 'QuietBot', agent: 'codex', noGreeting: true }
      )
    ).rejects.toThrow()

    expect(rpcCalls.map((call) => call.method)).not.toContain('bots.offer.reserve')
    expect(rpcCalls).toEqual([])
  })

  it('allows a noGreeting offer when the selected destination advertises bots.create-no-greeting.v1', async () => {
    const { environments, statuses } = seedRemoteDestination([
      BOTS_CREATE_RUNTIME_CAPABILITY,
      BOTS_REMOTE_OFFER_ACCEPT_RUNTIME_CAPABILITY,
      BOTS_CREATE_NO_GREETING_RUNTIME_CAPABILITY
    ])
    const routes = botOfferRoutes(environments, statuses, SOURCE_INSTALL_ID)
    const source = routes.find((route) => route.hostId === LOCAL_EXECUTION_HOST_ID)!
    const destination = routes.find((route) => route.hostId === toRuntimeExecutionHostId(ENV_ID))!

    await acceptBotOffer(
      source,
      destination,
      { botId: 'bot-source', offerId: 'offer-1' },
      { name: 'QuietBot', agent: 'codex', noGreeting: true }
    )

    const reserveCall = rpcCalls.find((call) => call.method === 'bots.offer.reserve')
    expect(reserveCall?.params).toMatchObject({
      create: { name: 'QuietBot', agent: 'codex', noGreeting: true }
    })
  })

  it('still accepts a normal offer without noGreeting on a destination lacking bots.create-no-greeting.v1', async () => {
    const { environments, statuses } = seedRemoteDestination([
      BOTS_CREATE_RUNTIME_CAPABILITY,
      BOTS_REMOTE_OFFER_ACCEPT_RUNTIME_CAPABILITY
    ])
    const routes = botOfferRoutes(environments, statuses, SOURCE_INSTALL_ID)
    const source = routes.find((route) => route.hostId === LOCAL_EXECUTION_HOST_ID)!
    const destination = routes.find((route) => route.hostId === toRuntimeExecutionHostId(ENV_ID))!

    await acceptBotOffer(
      source,
      destination,
      { botId: 'bot-source', offerId: 'offer-1' },
      { name: 'NormalBot', agent: 'codex' }
    )

    expect(rpcCalls.map((call) => call.method)).toEqual([
      'bots.agentChoices',
      'bots.offer.reserve',
      'bots.offer.create',
      'bots.offer.settle'
    ])
  })
})
