import type { TopoCloudAuthConfig } from '../../topo-profiles/cloud-auth/profile-cloud-auth-config'
import type { MobilePairingConnectionContext } from '../rpc/server/runtime-rpc-pairing-types'
import type { TopoRuntimeRpcServer } from '../rpc/server/runtime-rpc'
import type {
  DeviceCredentialInstalled,
  PairingGetEndpointsParams,
  PairingGetEndpointsResult,
  PairingProvisionRelayParams
} from '../../../shared/remote-runtime/relay/mobile-relay-credential-contract'
import type { RelayHostCloseReason } from '../../../shared/remote-runtime/relay/relay-host-close-reason'
import { isBackgroundRefreshSuspended } from '../../power/system-power-lifecycle'
import { relayIdentityKey } from './authentication/relay-auth-identity'
import { RelayAuthCoordinator } from './authentication/relay-auth-coordinator'
import { RelayUnavailableError } from './authentication/relay-readiness'
import { RelaySessionBroker } from './session-lifecycle/relay-session-broker'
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
import { relayAuthContextReader } from './authentication/relay-auth-context'
import { createRelayArtifactStoreToken } from './relay-artifact-store-token'

type DesktopRelayServiceOptions = {
  authConfig: TopoCloudAuthConfig
  userDataPath: string
  appVersion: string
  runtimeRpc: TopoRuntimeRpcServer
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
  private readonly runtimeRpc: TopoRuntimeRpcServer
  private readonly demandLedger: RelayDemandLedger
  private demandExpiryTimer: ReturnType<typeof setTimeout> | null = null
  private livenessTimer: ReturnType<typeof setInterval> | null = null
  private stopped = false
  /** A relay JWT for Claude artifact uploads, minted on demand when no phone keeps a broker live. */
  readonly relayTokenForArtifactStore: () => Promise<string | null>

  constructor(options: DesktopRelayServiceOptions) {
    const keypair = options.runtimeRpc.getE2EEKeypair()
    const mobileSocketWiring = options.runtimeRpc.getMobileSocketWiring()
    if (!keypair || !mobileSocketWiring) {
      throw new Error('mobile_runtime_not_ready')
    }
    this.runtimeRpc = options.runtimeRpc
    this.relayTokenForArtifactStore = createRelayArtifactStoreToken(options, keypair, {
      activeBroker: () => this.coordinator.getActiveBroker(),
      isStopped: () => this.stopped
    })
    this.revokeOutbox = options.runtimeRpc.getRelayRevokeOutbox()
    this.demandLedger = new RelayDemandLedger({
      deviceRegistry: options.runtimeRpc.getDeviceRegistry()!,
      botShareDevices: () => options.runtimeRpc.getBotShareDevices()?.list() ?? [],
      revokeOutbox: this.revokeOutbox,
      relayHostId: deriveRelayHostId(keypair.publicKey)
    })
    const regionPreference = createRelayRegionPreferenceReader(options)
    this.coordinator = new RelayAuthCoordinator({
      readContext: relayAuthContextReader(options, keypair),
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
          ...createRelayNetworkRoutes()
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
    this.clearLivenessTimer()
    this.coordinator.fenceAndCloseNow(hostCloseReason)
  }

  async createPairingRelay(
    relayDeviceId: string
  ): Promise<{ relay: PairingRelay; binding: RelayDeviceBinding }> {
    return await this.withTransientDemand(`pairing:${relayDeviceId}`, async () => {
      const broker = await this.requireActiveBroker(PAIRING_MINT_READINESS_WAIT_MS)
      const relay = await broker.createPairingRelay(relayDeviceId)
      return {
        relay,
        binding: {
          relayHostId: broker.hostId,
          relayDeviceId,
          ownerIdentityKey: broker.ownerIdentityKey,
          inviteExpiresAt: relay.inviteExpiresAt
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
      broker.ownerIdentityKey === item.ownerIdentityKey
    ) {
      void this.flushRevoke(broker, item)
    }
  }

  async getEndpoints(
    context: MobilePairingConnectionContext,
    params: PairingGetEndpointsParams
  ): Promise<PairingGetEndpointsResult> {
    if (this.isLocalOnlyMobileDevice(context.deviceId)) {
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
          context.transport.credentialKind !== 'resume'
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
    if (this.isLocalOnlyMobileDevice(context.deviceId)) {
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
    if (this.demandExpiryTimer) {
      clearTimeout(this.demandExpiryTimer)
      this.demandExpiryTimer = null
    }
    this.clearLivenessTimer()
    this.coordinator.stop()
  }

  private async flushRevokeOutbox(broker: RelaySessionBroker): Promise<void> {
    for (const item of this.revokeOutbox.pendingFor(broker.ownerIdentityKey, broker.hostId)) {
      await this.flushRevoke(broker, item)
    }
  }

  private clearLivenessTimer(): void {
    if (this.livenessTimer) {
      clearInterval(this.livenessTimer)
      this.livenessTimer = null
    }
  }

  /** Throws for devices that may not use the relay; true when the device opted out of it. */
  private isLocalOnlyMobileDevice(deviceId: string): boolean {
    if (!this.runtimeRpc.isRelayClientDevice(deviceId)) {
      throw new Error('mobile_device_not_found')
    }
    const registry = this.runtimeRpc.getDeviceRegistry()
    return registry?.getMobilePairingConnectionMode(deviceId) === 'local-only'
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
