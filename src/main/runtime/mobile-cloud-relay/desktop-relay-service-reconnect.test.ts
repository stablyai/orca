import { afterEach, describe, expect, it, vi } from 'vitest'
import type { OrcaCloudAuthConfig } from '../../orca-profiles/cloud-auth/profile-cloud-auth-config'
import type { MobileRelayStatusPublisher } from '../../../shared/remote-runtime/relay/mobile-relay-status'
import type { OrcaRuntimeRpcServer } from '../rpc/server/runtime-rpc'
import { publishSystemResume, publishSystemSuspend } from '../../power/system-power-lifecycle'
import { DesktopRelayService } from './desktop-relay-service'
import { createDesktopRelayServiceInstaller } from './desktop-relay-service-installer'
import { pairingAuthorizationForContext } from './pairing/relay-pairing-authorization'
import { ReconnectingRelayBroker } from './testing/reconnecting-relay-broker.test-fixture'

const brokers = vi.hoisted(() => {
  const opened: unknown[] = []
  return { opened }
})

vi.mock('./session-lifecycle/relay-session-broker', async () => {
  const { ReconnectingRelayBroker: Broker } =
    await import('./testing/reconnecting-relay-broker.test-fixture')
  class RelaySessionBroker extends Broker {
    static async connect(): Promise<RelaySessionBroker> {
      const broker = new RelaySessionBroker()
      brokers.opened.push(broker)
      return broker
    }
  }
  return { RelaySessionBroker }
})
vi.mock('./authentication/relay-auth-context', () => ({
  readRelayAuthContext: async () => ({
    identity: { userId: 'user', profileId: 'profile', organizationId: 'org' },
    accessToken: 'token',
    relayEntitled: true
  })
}))
vi.mock('./relay-network-routes', () => ({ createRelayNetworkRoutes: () => ({}) }))
vi.mock('./region-selection/relay-region-preference-reader', () => ({
  createRelayRegionPreferenceReader: () => ({})
}))

const AUTH = 'https://auth.example.test'
const AUTH_CONFIG: OrcaCloudAuthConfig = {
  apiBaseUrl: AUTH,
  authorizeEndpoint: AUTH,
  sessionEndpoint: AUTH,
  refreshEndpoint: AUTH,
  capabilitiesEndpoint: AUTH,
  profileEndpoint: AUTH,
  orgEndpoint: AUTH,
  logoutEndpoint: AUTH,
  relayTokenEndpoint: AUTH,
  connectorTokenEndpoint: AUTH,
  relayDirectorUrl: 'https://director.example.test',
  clientId: 'orca-desktop',
  scope: 'openid'
}

function createService(onStatus: MobileRelayStatusPublisher = () => {}): DesktopRelayService {
  const runtimeRpc = {
    getE2EEKeypair: () => ({
      publicKey: new Uint8Array(32),
      secretKey: new Uint8Array(32),
      publicKeyB64: ''
    }),
    getMobileSocketWiring: () => ({}),
    getRelayRevokeOutbox: () => ({ pendingFor: () => [] }),
    getDeviceRegistry: () => ({
      listDevices: () => [],
      getDevice: () => null,
      getMobilePairingConnectionMode: () => 'automatic'
    }),
    getBotShareDevices: () => null,
    isRelayClientDevice: () => true
  }
  return new DesktopRelayService({
    authConfig: AUTH_CONFIG,
    userDataPath: '/nonexistent',
    appVersion: '1.2.3',
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the stub covers every runtime RPC member the service and its demand ledger call.
    runtimeRpc: runtimeRpc as unknown as OrcaRuntimeRpcServer,
    onStatus
  })
}

function openedBroker(): ReconnectingRelayBroker {
  const [broker] = brokers.opened
  if (!(broker instanceof ReconnectingRelayBroker) || brokers.opened.length !== 1) {
    throw new Error(`expected one broker, got ${brokers.opened.length}`)
  }
  return broker
}

describe('DesktopRelayService pairing while the Relay control reconnects', () => {
  afterEach(() => {
    brokers.opened.length = 0
  })

  it('keeps the reconnecting broker, waits for it, and reports its close code', async () => {
    const service = createService()
    try {
      await service.createPairingRelay('phone-1')
      const broker = openedBroker()

      // A server Retry-After keeps the next attempt past the deadline: fail now with the close code.
      broker.drop(4409, { at: Number.MAX_SAFE_INTEGER, retryAfter: true })
      await expect(service.createPairingRelay('phone-2')).rejects.toThrow(
        'relay_control_closed_4409'
      )

      // A long client backoff (say after a Wi-Fi drop) is pulled forward by Pair.
      broker.drop(1006, { at: Number.MAX_SAFE_INTEGER })
      const pairing = service.createPairingRelay('phone-3')
      await vi.waitFor(() => expect(broker.attemptWaiters.size).toBe(1))
      expect(broker.expedited).toBe(1)
      broker.endAttempt(true)
      await expect(pairing).resolves.toMatchObject({
        relay: { inviteToken: 'invite-phone-3' }
      })
      expect(openedBroker()).toBe(broker)
    } finally {
      service.stop()
    }
  })

  it('answers a phone endpoints request with no Relay at once while the control reconnects', async () => {
    const service = createService()
    try {
      await service.createPairingRelay('phone-1')
      const broker = openedBroker()
      broker.drop(1006, { at: Number.MAX_SAFE_INTEGER })

      await expect(
        service.getEndpoints(
          { deviceId: 'phone-1', connectionId: 'conn-1', transport: { transport: 'direct' } },
          {}
        )
      ).resolves.toEqual({ v: 1, relay: null })
      expect(broker.attemptWaiters.size).toBe(0)
      expect(broker.expedited).toBe(0)
      expect(openedBroker()).toBe(broker)
    } finally {
      service.stop()
    }
  })

  it('renews or installs no Relay credential from a lane: its connection is another share’s', async () => {
    const service = createService()
    try {
      await service.createPairingRelay('phone-1')
      const onLane = (credentialKind: 'invite' | 'resume') => ({
        deviceId: 'share-2',
        connectionId: 'conn-1',
        transport: {
          transport: 'relay' as const,
          relayHostId: 'relay-host-1',
          relayDeviceId: 'share-1',
          basisConnId: 'link-of-share-1',
          credentialKind,
          carrier: {
            deviceId: 'share-1',
            share: { botId: 'bot-1', accountId: 'ann' },
            hasSignedIn: () => false
          }
        }
      })
      await expect(
        service.getEndpoints(onLane('resume'), { resumeConfirmReqId: 'r'.repeat(16) })
      ).rejects.toThrow('resume_confirmation_unavailable')
      expect(pairingAuthorizationForContext(onLane('invite'), 'relay-host-1')).toBeNull()
    } finally {
      service.stop()
    }
  })
})

describe('DesktopRelayService install refused by a sign-out', () => {
  it('leaves nothing behind to answer the next wake', async () => {
    const statuses: string[] = []
    const installer = createDesktopRelayServiceInstaller({
      runtimeRpc: { setMobileRelayPairingProvider: () => {} },
      whenNetworkReady: Promise.resolve(),
      isFenced: () => false,
      create: async () => {
        const service = createService((status) => statuses.push(status))
        installer.suspend()
        return service
      },
      onInstalled: () => {}
    })
    await expect(installer.ensure()).resolves.toBe(false)

    publishSystemSuspend()
    publishSystemResume()
    // A real account read takes a turn of the event loop, not just a microtask.
    await new Promise((resolve) => setImmediate(resolve))
    expect(statuses).not.toContain('standby')
  })
})
