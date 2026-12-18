import { afterEach, describe, expect, it, vi } from 'vitest'
import type { MobileSocketWiring } from '../../rpc/mobile/mobile-socket-wiring'
import type { TopoCloudAuthConfig } from '../../../topo-profiles/cloud-auth/profile-cloud-auth-config'
import type { RelayOriginPoolOptions } from '../origin-lifecycle/relay-origin-pool-options'
import type * as HttpClientModule from '../director/relay-http-client'
import type * as RenewalOriginModule from './relay-renewal-origin'
import type { RelayRenewal } from './relay-renewal-origin'
import { RelaySessionBroker } from './relay-session-broker'

const mocks = vi.hoisted(() => {
  class FakePool {
    static last: FakePool | null = null
    readonly activeAssignment = null
    readonly refreshAuthorization = vi.fn()
    constructor(readonly options: RelayOriginPoolOptions) {
      FakePool.last = this
    }
    async openInitial(): Promise<void> {}
    hasLiveControl(): boolean {
      return true
    }
    closeNow(): void {}
  }
  return { FakePool, renew: vi.fn<() => Promise<RelayRenewal>>() }
})

vi.mock('../origin-lifecycle/relay-origin-pool', () => ({ RelayOriginPool: mocks.FakePool }))
vi.mock('../director/relay-http-client', async (importOriginal) => ({
  ...(await importOriginal<typeof HttpClientModule>()),
  exchangeRelayAuthorization: async () => ({
    relayToken: 'relay-jwt-1',
    expiresAt: NOW + 60 * 60_000
  }),
  requestRelayAssignment: async () => ({
    v: 1,
    cellUrl: 'https://cell.example.test',
    assignmentEpoch: 1,
    lease: 'lease'
  })
}))
vi.mock('./relay-renewal-origin', async (importOriginal) => ({
  ...(await importOriginal<typeof RenewalOriginModule>()),
  renewRelayAuthorization: mocks.renew
}))

const NOW = 1_800_000_000_000

async function connectBroker(): Promise<{
  broker: RelaySessionBroker
  renewAuthorization: () => Promise<boolean>
}> {
  const broker = await RelaySessionBroker.connect({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the mocked exchange and assignment never read the config.
    authConfig: { relayDirectorUrl: 'https://director.example.test' } as TopoCloudAuthConfig,
    accessToken: 'access-token',
    identity: { userId: 'user-1', profileId: 'profile-1', organizationId: 'org-1' },
    keypair: { publicKey: new Uint8Array(32), secretKey: new Uint8Array(32), publicKeyB64: '' },
    appVersion: '1.2.3',
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the mocked pool never touches the wiring.
    mobileSocketWiring: {} as MobileSocketWiring,
    isCurrent: () => true,
    refreshAccessToken: async () => ({ accessToken: 'access-token-2' }),
    onStatus: () => {},
    now: () => NOW
  })
  const renewAuthorization = mocks.FakePool.last?.options.renewAuthorization
  if (!renewAuthorization) {
    throw new Error('test: the broker must give its pool a renewal hook')
  }
  return { broker, renewAuthorization }
}

describe('RelaySessionBroker forced token refresh', () => {
  afterEach(() => {
    mocks.renew.mockReset()
    vi.restoreAllMocks()
  })

  it('shares one token exchange between concurrent 4401 recoveries', async () => {
    let answer: (renewal: RelayRenewal) => void = () => {}
    mocks.renew.mockReturnValue(new Promise((resolve) => (answer = resolve)))
    const { broker, renewAuthorization } = await connectBroker()

    const first = renewAuthorization()
    const second = renewAuthorization()
    answer({
      kind: 'renewed',
      authorization: { relayToken: 'relay-jwt-2', expiresAt: NOW + 60 * 60_000 }
    })

    await expect(Promise.all([first, second])).resolves.toEqual([true, true])
    expect(mocks.renew).toHaveBeenCalledTimes(1)
    expect(mocks.FakePool.last?.refreshAuthorization).toHaveBeenCalledWith('relay-jwt-2')
    broker.closeNow()
  })

  it('reports a failed exchange so the pool backs off instead of re-assigning', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    mocks.renew.mockRejectedValue(new Error('relay_token-exchange_failed_503'))
    const { broker, renewAuthorization } = await connectBroker()

    await expect(renewAuthorization()).resolves.toBe(false)
    expect(mocks.FakePool.last?.refreshAuthorization).not.toHaveBeenCalled()
    broker.closeNow()
  })
})
