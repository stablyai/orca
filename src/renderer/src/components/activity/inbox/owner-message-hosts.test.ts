import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  installSharedBotHostCatalog,
  sharedBotHostsAnswered
} from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { runtimeEnvironmentStatusFromSnapshot } from '#shared/remote-runtime/host-status/runtime-host-status'
import type { RuntimeStatus } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import { OWNER_MESSAGES_RUNTIME_CAPABILITY } from '#shared/owner-messages/owner-messages-runtime-capability'
import { computeOwnerMessageHosts } from './owner-message-hosts'

const SHARED_ENV = 'shared-env'

function connected(environmentId: string, capabilities: string[]) {
  return runtimeEnvironmentStatusFromSnapshot({
    environmentId,
    pairingRevision: 0,
    sequence: 1,
    checkedAt: 1,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: host selection reads only capabilities.
    status: { runtimeId: `${environmentId}-runtime`, capabilities } as unknown as RuntimeStatus,
    verification: 'verified',
    transport: 'ready'
  })
}

const SERVES = [OWNER_MESSAGES_RUNTIME_CAPABILITY]
const statuses = new Map([
  ['own-ssh', connected('own-ssh', SERVES)],
  ['older', connected('older', [])],
  [SHARED_ENV, connected(SHARED_ENV, SERVES)]
])
const environments = [
  { id: 'own-ssh', name: 'Build box' },
  { id: 'older', name: 'Old server' },
  { id: 'offline', name: 'Laptop' },
  { id: SHARED_ENV, name: 'Shared' }
]

let stopCatalog: () => void = () => {}
let listShares: () => Promise<unknown>

beforeEach(() => {
  listShares = async () => ({
    sharing: true,
    hosts: [
      {
        environmentId: SHARED_ENV,
        shareId: 'share-1',
        botId: 'bot-1',
        botName: 'Ivy',
        ownerName: 'A teammate',
        link: 'live',
        holds: true,
        held: []
      }
    ],
    requests: []
  })
  vi.stubGlobal('window', {
    api: { sharedBotHosts: { onChanged: () => () => {}, list: () => listShares() } }
  })
})

afterEach(() => {
  stopCatalog()
  vi.unstubAllGlobals()
})

const hostsNow = (): string[] =>
  computeOwnerMessageHosts(
    { runtimeEnvironments: environments, runtimeStatusByEnvironmentId: statuses },
    { webClient: false }
  ).map(({ hostId }) => hostId)

describe('the computers whose agent messages Activity reads', () => {
  it('is this computer alone while main has not listed the shared hosts, or could not', async () => {
    listShares = () => new Promise(() => {})
    stopCatalog = installSharedBotHostCatalog()
    expect(hostsNow()).toEqual(['local'])
    stopCatalog()

    listShares = () => Promise.reject(new Error('main is gone'))
    stopCatalog = installSharedBotHostCatalog()
    await sharedBotHostsAnswered()
    expect(hostsNow()).toEqual(['local'])
  })

  it("is this computer and the owner's own connected servers that serve them, never a teammate's", async () => {
    stopCatalog = installSharedBotHostCatalog()
    await sharedBotHostsAnswered()
    const hosts = computeOwnerMessageHosts(
      { runtimeEnvironments: environments, runtimeStatusByEnvironmentId: statuses },
      { webClient: false }
    )
    expect(hosts.map(({ hostId, target, name }) => ({ hostId, target, name }))).toEqual([
      { hostId: 'local', target: { kind: 'local' }, name: null },
      {
        hostId: 'runtime:own-ssh',
        target: { kind: 'environment', environmentId: 'own-ssh' },
        name: 'Build box'
      }
    ])
  })

  it('is the server alone, under the id the bot catalog keys it by, in a paired web window', () => {
    vi.stubGlobal('__ORCA_WEB_CLIENT__', true)
    const hosts = computeOwnerMessageHosts(
      {
        runtimeEnvironments: [{ id: 'own-ssh', name: 'Build box' }],
        runtimeStatusByEnvironmentId: statuses
      },
      { webClient: true }
    )
    expect(hosts.map(({ hostId, target }) => ({ hostId, target }))).toEqual([
      { hostId: 'runtime:own-ssh', target: { kind: 'environment', environmentId: 'own-ssh' } }
    ])
  })
})
