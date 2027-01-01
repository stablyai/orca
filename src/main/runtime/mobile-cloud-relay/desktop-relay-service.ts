import type { OrcaCloudAuthConfig } from '../../orca-profiles/cloud-auth/profile-cloud-auth-config'
import type { MobilePairingConnectionContext } from '../rpc/server/runtime-rpc-pairing-types'
import type { OrcaRuntimeRpcServer } from '../rpc/server/runtime-rpc'
import type {
  DeviceCredentialInstalled,
  PairingGetEndpointsParams,
  PairingGetEndpointsResult,
  PairingProvisionRelayParams
} from '../../../shared/remote-runtime/relay/mobile-relay-credential-contract'
import type { RelayHostCloseReason } from '../../../shared/remote-runtime/relay/relay-host-close-reason'
import { isBackgroundRefreshSuspended } from '../../power/system-power-lifecycle'
import { readRelayAuthContext } from './authentication/relay-auth-context'
import { relayIdentityKey } from './authentication/relay-auth-identity'
import { sameRelayAccount } from './authentication/same-relay-account'
import { RelayAuthCoordinator } from './authentication/relay-auth-coordinator'
import { RelayUnavailableError } from './authentication/relay-readiness'
import { RelaySessionBroker } from './session-lifecycle/relay-session-broker'
import type { ProxyLookupSession } from '../../network/electron-default-proxy-session'
import type { MobileRelayStatusPublisher } from '../../../shared/remote-runtime/relay/mobile-relay-status'
import type { PairingRelay } from '../../../shared/remote-runtime/pairing/mobile-relay-pairing-offer'
import type {
  RelayRevokeOutbox,
  RelayDeviceBinding,
  RelayRevokeOutboxItem
} from './pairing/relay-revoke-outbox'
import { pairingAuthorizationForContext } from './pairing/relay-pairing-authorization'
import { deriveRelayHostId } from './director/relay-http-client'
import { RelayDemandLedger } from './demand/relay-demand-ledger'
import { createRelayRegionPreferenceReader } from './region-selection/relay-region-preference-reader'
import { createRelayNetworkRoutes } from './relay-network-routes'

type DesktopRelayServiceOptions = {
  authConfig: OrcaCloudAuthConfig
  userDataPath: string
  appVersion: string
  runtimeRpc: OrcaRuntimeRpcServer
  proxySession?: ProxyLookupSession
  onStatus: MobileRelayStatusPublisher
}

// Revive dead brokers lacking retry timers (sleep/token expiry) without requiring user Retry.
const RELAY_LIVENESS_INTERVAL_MS = 5 * 60_000
// Phone readiness budgets are shorter so replies arrive before their deadline.
const PAIRING_MINT_READINESS_WAIT_MS = 20_000
const PHONE_REQUEST_READINESS_WAIT_MS = 10_000

export class DesktopRelayService {
  private readonly coordinator: RelayAuthCoordinator
  private readonly revokeOutbox: RelayRevokeOutbox
  private readonly runtimeRpc: OrcaRuntimeRpcServer
  private readonly demandLedger: RelayDemandLedger
  private demandExpiryTimer: ReturnType<typeof setTimeout> | null = null
  private livenessTimer: ReturnType<typeof setInterval> | null = null
  private stopped = false

  constructor(options: DesktopRelayServiceOptions) {
    const keypair = options.runtimeRpc.getE2EEKeypair()
    const mobileSocketWiring = options.runtimeRpc.getMobileSocketWiring()
    if (!keypair || !mobileSocketWiring) {
      throw new Error('mobile_runtime_not_ready')
    }
    this.runtimeRpc = options.runtimeRpc
    this.revokeOutbox = options.runtimeRpc.getRelayRevokeOutbox()
    const phones = options.runtimeRpc.getDeviceRegistry()
    const shares = options.runtimeRpc.getBotShareDevices()
    this.revokeOutbox.dropLeftovers(
      (deviceId) => {
        const gone = [phones, shares].every(
          (all) => all?.lookupDeviceKey(deviceId).kind === 'unknown'
        )
        return phones?.getDevice(deviceId) ?? shares?.get(deviceId) ?? (gone ? null : 'unsure')
      },
      (binding) => options.runtimeRpc.setRelayDeviceBinding(binding.relayDeviceId, binding)
    )
    this.demandLedger = new RelayDemandLedger({
      deviceRegistry: options.runtimeRpc.getDeviceRegistry()!,
      botShareDevices: () => options.runtimeRpc.getBotShareDevices()?.list() ?? [],
      revokeOutbox: this.revokeOutbox,
      relayHostId: deriveRelayHostId(keypair.publicKey)
    })
    const regionPreference = createRelayRegionPreferenceReader(options)
    this.coordinator = new RelayAuthCoordinator({
      readContext: (rejectedAccessToken, reason) =>
        readRelayAuthContext(options.authConfig, options.userDataPath, rejectedAccessToken, reason),
      hasDemand: ({ identity }) => this.demandLedger.hasDemand(relayIdentityKey(identity)),
      openBroker: async ({ context, isCurrent, refreshAccessToken }) => {
        const broker = await RelaySessionBroker.connect({
          authConfig: options.authConfig,
          accessToken: context.accessToken,
          identity: context.identity,
          keypair,
          appVersion: options.appVersion,
          mobileSocketWiring,
          isCurrent,
          refreshAccessToken,
          // A self-closed broker is neither live nor recovering, so this rebuilds it now.
          onSelfClose: () => this.ensureLive(),
          resolvePreferredRegion: regionPreference.resolvePreferredRegion,
          measureRegionDecision: regionPreference.measureRegionDecision,
          onAssignedCellActive: regionPreference.noteAssignedCell,
          onStatus: options.onStatus,
          ...createRelayNetworkRoutes(options.proxySession)
        })
        void this.flushRevokeOutbox(broker)
        return broker
      },
      onStatus: options.onStatus
    })
  }

  start(): void {
    this.refreshDemand()
  }

  ensureLive(): void {
    if (!this.stopped) {
      this.coordinator.ensureLive()
    }
  }

  authMutated(): void {
    this.refreshDemand()
  }

  fenceAndCloseNow(hostCloseReason?: RelayHostCloseReason): void {
    // Hard sign-out fences must stop ticks until the next auth mutation re-arms demand.
    clearInterval(this.livenessTimer ?? undefined)
    this.livenessTimer = null
    this.coordinator.fenceAndCloseNow(hostCloseReason)
  }

  async createPairingRelay(
    relayDeviceId: string
  ): Promise<{ relay: PairingRelay; binding: RelayDeviceBinding; now: () => number }> {
    return await this.withTransientDemand(`pairing:${relayDeviceId}`, async () => {
      const broker = await this.requireActiveBroker(PAIRING_MINT_READINESS_WAIT_MS)
      const { relay, now } = await broker.createPairingRelay(relayDeviceId)
      return {
        relay,
        now,
        binding: {
          relayHostId: broker.hostId,
          relayDeviceId,
          ownerIdentityKey: broker.ownerIdentityKey,
          // On the local clock, which demand is judged by; the relay may have had to correct it.
          inviteExpiresAt: relay.inviteExpiresAt - now() + Date.now()
        }
      }
    })
  }

  onDeviceRevokeQueued(item: RelayRevokeOutboxItem): void {
    this.refreshDemand()
    const broker = this.coordinator.getActiveBroker()
    if (
      broker instanceof RelaySessionBroker &&
      broker.hostId === item.relayHostId &&
      sameRelayAccount(broker.ownerIdentityKey, item.ownerIdentityKey)
    ) {
      void this.flushRevoke(broker, item)
    }
  }

  async getEndpoints(
    context: MobilePairingConnectionContext,
    params: PairingGetEndpointsParams
  ): Promise<PairingGetEndpointsResult> {
    this.requireMobileDevice(context.deviceId)
    if (
      this.runtimeRpc.getDeviceRegistry()?.getMobilePairingConnectionMode(context.deviceId) ===
      'local-only'
    ) {
      return { v: 1, relay: null }
    }
    return await this.withTransientDemand(`endpoints:${context.deviceId}`, async () => {
      // A reconnecting control answers relay:null now; the phone asks again rather than block.
      const broker = await this.requireActiveBroker(PHONE_REQUEST_READINESS_WAIT_MS, false).catch(
        () => null
      )
      if (!broker?.endpoint) {
        return { v: 1, relay: null }
      }
      this.assertRelayHost(context, broker)
      const relayDeviceId = this.resolveRelayBindingDeviceId(context.deviceId)
      const result: PairingGetEndpointsResult = { v: 1, relay: broker.endpoint }
      if (params.installReqId) {
        result.installStatus = await broker.credentialInstallStatus(
          relayDeviceId,
          params.installReqId
        )
      }
      if (params.resumeConfirmReqId) {
        if (
          context.transport.transport !== 'relay' ||
          context.transport.credentialKind !== 'resume' ||
          // Its connection is another share's, whose credential this would renew instead.
          context.transport.carrier
        ) {
          throw new Error('resume_confirmation_unavailable')
        }
        result.resumeConfirmation = await broker.confirmResume(
          context.transport.basisConnId,
          params.resumeConfirmReqId
        )
      }
      return result
    })
  }

  async provisionRelay(
    context: MobilePairingConnectionContext,
    params: PairingProvisionRelayParams
  ): Promise<DeviceCredentialInstalled> {
    this.requireMobileDevice(context.deviceId)
    if (
      this.runtimeRpc.getDeviceRegistry()?.getMobilePairingConnectionMode(context.deviceId) ===
      'local-only'
    ) {
      throw new Error('relay_disabled_for_device')
    }
    return await this.withTransientDemand(`provision:${context.deviceId}`, async () => {
      const broker = await this.requireActiveBroker(PHONE_REQUEST_READINESS_WAIT_MS)
      if (!broker.endpoint) {
        throw new Error('relay_control_not_active')
      }
      this.assertRelayHost(context, broker)
      const authorization = pairingAuthorizationForContext(context, broker.hostId)
      if (!authorization) {
        // Resume confirmation proves renewal, never either initial-install authorization mode.
        throw new Error('relay_provision_authorization_unavailable')
      }
      const relayDeviceId = this.resolveRelayBindingDeviceId(context.deviceId)
      if (
        !(await this.runtimeRpc.setRelayDeviceBinding(relayDeviceId, {
          relayHostId: broker.hostId,
          relayDeviceId,
          ownerIdentityKey: broker.ownerIdentityKey
        }))
      ) {
        throw new Error('mobile_device_not_found')
      }
      this.refreshDemand()
      return await broker.installCredential(relayDeviceId, params, authorization)
    })
  }

  // Migrated mobile device-key rows inherit their parent token row's existing Relay credential family.
  private resolveRelayBindingDeviceId(deviceId: string): string {
    const registry = this.runtimeRpc.getDeviceRegistry()
    const parent = registry?.getDevice(deviceId)?.forkedFrom
    return parent && registry?.getDevice(parent)?.relayBinding ? parent : deviceId
  }

  demandStateChanged(): void {
    this.refreshDemand()
  }

  stop(): void {
    this.stopped = true
    clearTimeout(this.demandExpiryTimer ?? undefined)
    this.demandExpiryTimer = null
    clearInterval(this.livenessTimer ?? undefined)
    this.livenessTimer = null
    this.coordinator.stop()
  }

  private async flushRevokeOutbox(broker: RelaySessionBroker): Promise<void> {
    for (const item of this.revokeOutbox.pendingFor(broker.ownerIdentityKey, broker.hostId)) {
      await this.flushRevoke(broker, item)
    }
  }

  private requireMobileDevice(deviceId: string): void {
    if (!this.runtimeRpc.isRelayClientDevice(deviceId)) {
      throw new Error('mobile_device_not_found')
    }
  }

  private assertRelayHost(
    context: MobilePairingConnectionContext,
    broker: RelaySessionBroker
  ): void {
    if (
      context.transport.transport === 'relay' &&
      context.transport.relayHostId !== broker.hostId
    ) {
      throw new Error('stale_relay_connection')
    }
  }

  private async flushRevoke(
    broker: RelaySessionBroker,
    item: RelayRevokeOutboxItem
  ): Promise<void> {
    try {
      await broker.revokeDevice(item.relayDeviceId, item.reqId)
      this.revokeOutbox.remove(item.reqId)
      this.refreshDemand()
    } catch {
      // Durable revoke reqId survives reconnect; remote retry must not delay local revocation.
    }
  }

  private async withTransientDemand<T>(key: string, operation: () => Promise<T>): Promise<T> {
    const release = this.demandLedger.acquireTransient(key)
    this.refreshDemand()
    try {
      return await operation()
    } finally {
      release()
      this.refreshDemand()
    }
  }

  private async requireActiveBroker(waitMs: number, recover = true): Promise<RelaySessionBroker> {
    const readiness = await this.coordinator.waitForReadiness(waitMs, recover)
    if (readiness.ready && readiness.broker instanceof RelaySessionBroker) {
      return readiness.broker
    }
    throw new RelayUnavailableError(
      readiness.ready ? { reason: 'control_not_active', retryAt: null } : readiness
    )
  }

  private refreshDemand(background = false): void {
    if (this.stopped) {
      return
    }
    this.livenessTimer ??= setInterval(() => {
      if (!isBackgroundRefreshSuspended()) {
        this.ensureLive()
      }
    }, RELAY_LIVENESS_INTERVAL_MS)
    clearTimeout(this.demandExpiryTimer ?? undefined)
    this.demandExpiryTimer = null
    this.coordinator.reconcile(background)
    const expiresAt = this.demandLedger.nextPendingExpiry()
    if (expiresAt !== null) {
      // Expired unscanned invites must release standing control even without a surviving renderer.
      const delay = Math.max(1, expiresAt - Date.now() + 1)
      this.demandExpiryTimer = setTimeout(() => this.refreshDemand(true), delay)
    }
  }
}
