import {
  isTestRelayRuntimeDevice,
  runtimeRelayPairingTestSwitchOn
} from '../../../../shared/remote-runtime/pairing/runtime-relay-endpoint'
import type { RuntimeDeviceGrant } from '../callers/rpc-method-permission'
import type { DeviceRegistry } from './pairing/device-registry'
import type { BotShareDeviceStore } from './pairing/bot-share-device-store'
import type { DesktopPairingNotification } from '../../../../shared/remote-runtime/pairing/desktop-pairing-notification'
import type { DeviceScope } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { AccountPhone, TokenDeviceEntry } from './pairing/device-entry'
import type { E2EEKeypair } from './pairing/e2ee-keypair'
import type { MobileSocketWiring } from '../mobile/mobile-socket-wiring'
import type {
  RelayDeviceBinding,
  RelayRevokeOutbox
} from '../../mobile-cloud-relay/pairing/relay-revoke-outbox'
import type { PushUnregisterOutbox } from '../../push/push-unregister-outbox'
import { encodePairingOffer } from '../../../../shared/remote-runtime/pairing/pairing'
import { PAIRING_OFFER_VERSION } from '../../../../shared/remote-runtime/pairing/mobile-relay-pairing-offer'
import type { RuntimePairingReach } from '../../../../shared/remote-runtime/pairing/runtime-pairing-reach'
import {
  validatePairingOfferPrerequisites,
  type PairingOfferPrerequisites
} from './pairing/pairing-offer-prerequisites'
import { RuntimeRpcNetworkExposure } from './runtime-rpc-network-exposure'
import { MobileDesktopRelay } from '../../mobile-desktop-relay/mobile-desktop-relay'
import { RelayedPhoneServers } from '../../mobile-desktop-relay/relayed-phone-servers'
import type { MobileDesktopRelayHosts } from '../../mobile-desktop-relay/mobile-desktop-relay-hosts'
import { MobileRelayHostCatalog } from '../../mobile-desktop-relay/mobile-relay-host-catalog'
import { OnDemandServerWorktreeRows } from '../../mobile-desktop-relay/on-demand-server-worktree-rows'
import { getHostDisplayLabelOverrides } from '../../../../shared/execution-host/host-setting-overrides'
import type { DelegatedPhone } from '../../../../shared/remote-runtime/pairing/delegated-mobile-device-contract'
import { relayedPhoneRoster } from './relayed-device-roster'
import { allocateTerminalSubscriptionStreamId } from '../methods/terminal/terminal-subscription-stream-id'
import { isStructuredNativeChatDefaultFor } from '../methods/structured-sessions/structured-agent-session-policy'
import {
  createWebClientUrl,
  DEVICE_REGISTRY_UNAVAILABLE_GUIDANCE,
  pairingUnavailable,
  type MobileRelayPairingProvider,
  type PairingOfferUnavailable
} from './runtime-rpc-pairing-types'
import {
  pendingVmCheckouts,
  publishPendingVmCheckoutRepoChanges
} from '../../../ephemeral-vm/pending-vm-checkouts'
import { readRelayHostBotCounts } from '../../mobile-desktop-relay/mobile-relay-host-descriptions'
import { createRecipeVmRelayLookups } from '../../mobile-desktop-relay/asleep-recipe-worktree-rows'

export class RuntimeRpcPairing extends RuntimeRpcNetworkExposure {
  getDeviceRegistry(): DeviceRegistry | null {
    return this.deviceRegistry
  }

  getBotShareDevices(): BotShareDeviceStore | null {
    return this.botShareDevices
  }

  /** A device that signs in through Relay on its own: a phone, or a teammate's share device. */
  isRelayClientDevice(deviceId: string): boolean {
    const device = this.deviceRegistry?.getDevice(deviceId)
    return (
      device?.scope === 'mobile' ||
      isTestRelayRuntimeDevice(device) ||
      (this.botShareDevices?.get(deviceId) ?? null) !== null
    )
  }

  getE2EEPublicKey(): string | null {
    return this.e2eeKeypair?.publicKeyB64 ?? null
  }

  getE2EEKeypair(): E2EEKeypair | null {
    return this.e2eeKeypair
  }

  getMobileSocketWiring(): MobileSocketWiring | null {
    return this.mobileSocketWiring
  }

  getRelayRevokeOutbox(): RelayRevokeOutbox {
    return this.relayRevokeOutbox
  }

  getPushUnregisterOutbox(): PushUnregisterOutbox {
    return this.pushUnregisterOutbox
  }

  /** Binds a phone or share device to its Relay credential, in whichever store holds it. */
  async setRelayDeviceBinding(deviceId: string, binding: RelayDeviceBinding): Promise<boolean> {
    const share = this.botShareDevices?.get(deviceId) ?? null
    const phone = share ? null : this.deviceRegistry?.getDevice(deviceId)
    const current =
      share ??
      (phone?.scope === 'mobile' &&
      this.deviceRegistry?.getMobilePairingConnectionMode(deviceId) !== 'local-only'
        ? phone
        : null) ??
      // Test-only: a paired desktop takes a Relay binding in a dev build (runtime-relay-endpoint.ts).
      (phone?.scope === 'runtime' && runtimeRelayPairingTestSwitchOn() ? phone : null)
    if (!current) {
      return false
    }
    if (
      current.relayBinding &&
      (current.relayBinding.relayHostId !== binding.relayHostId ||
        current.relayBinding.ownerIdentityKey !== binding.ownerIdentityKey)
    ) {
      // Switching account/host must durably revoke the old cloud credential family even while that account is offline.
      if (!this.queueRelayDeviceRevoke(current.relayBinding)) {
        return false
      }
    }
    const updated =
      (share
        ? await this.botShareDevices?.setRelayBinding(deviceId, binding)
        : this.deviceRegistry?.setRelayBinding(deviceId, binding)) ?? false
    if (updated) {
      this.mobileRelayPairingProvider?.onDemandStateChanged?.()
    }
    return updated
  }

  // Why: only the desktop shell can surface UI; headless serve leaves this unset.
  setOnUnpairedDeviceAuthFailure(callback: (() => void) | null): void {
    this.onUnpairedDeviceAuthFailure = callback
  }

  // Why: only the desktop shell surfaces pairing notices; headless serve leaves this unset.
  setOnDesktopPairingNotification(
    callback: ((notification: DesktopPairingNotification) => void) | null
  ): void {
    this.onDesktopPairingNotification = callback
  }

  // Registry instances are replaced on restart, so the listener lives here and is rebound per instance.
  setOnPairedDevicesChanged(callback: (() => void) | null): void {
    this.onPairedDevicesChanged = callback
  }

  setMobileRelayPairingProvider(provider: MobileRelayPairingProvider | null): void {
    this.mobileRelayPairingProvider = provider
  }

  setMobileRelayPairingProviderInstaller(install: (() => Promise<unknown>) | null): void {
    this.mobileRelayPairingProviderInstaller = install
  }

  setMobileDesktopRelayHosts(hosts: MobileDesktopRelayHosts | null): void {
    this.mobileDesktopRelay?.dispose()
    this.mobileDesktopRelay = hosts
      ? new MobileDesktopRelay({
          hosts,
          listPhones: (environmentId) => this.listRelayedDevices(environmentId),
          runtimeClients: this.relayedRuntimeClients,
          relayedPhoneServers: new RelayedPhoneServers(this.userDataPath),
          // Share local stream allocator so relayed ids cannot collide on phone sockets.
          allocateStreamId: allocateTerminalSubscriptionStreamId,
          nativeChatDefault: (agent) => isStructuredNativeChatDefaultFor(this.runtime, agent),
          sourceControlAiSettings: () => this.runtime.requireStore().getSettings(),
          phoneConnectionMode: (deviceId) =>
            this.deviceRegistry?.getMobilePairingConnectionMode(deviceId) === 'local-only'
              ? 'local-only'
              : 'automatic',
          prepareBrowserHost: async (host) => {
            if (this.runtime.getStatus().capabilities?.includes('browser.screencast.v1')) {
              const placement = await hosts.prepareBrowserHost?.(
                host,
                this.runtime.requireStore().getSettings().browserClientHostedRemoteEnabled !== false
              )
              return placement?.kind === 'client' ? placement.browserHostClientId : null
            }
            return null
          }
        })
      : null
    const { pairedServerRows } = this.runtime
    this.detachPairedServerRows?.()
    this.detachPairedServerRows = hosts && pairedServerRows ? pairedServerRows.attach(hosts) : null
    this.mobileRelayHostCatalog = hosts
      ? new MobileRelayHostCatalog({
          hosts,
          serverRows: pairedServerRows ?? new OnDemandServerWorktreeRows(hosts),
          hostLabelOverrides: () =>
            getHostDisplayLabelOverrides(this.runtime.requireStore().getSettings()),
          getWorkspaceSession: (hostId) => this.runtime.getWorkspaceSessionForHost(hostId),
          recipeEnvironmentsFor: (hostId) =>
            this.runtime.describeRecipeWorkspaceEnvironments(hostId),
          ...createRecipeVmRelayLookups(this.userDataPath, () =>
            this.runtime.peekStore()?.getRepos()
          ),
          pendingVmCheckouts: () => pendingVmCheckouts.current(),
          hostBotCounts: () => readRelayHostBotCounts(this.runtime)
        })
      : null
    this.detachRelayHostsChanges?.()
    const mobileRelayHostCatalog = this.mobileRelayHostCatalog
    const detachers = [
      mobileRelayHostCatalog?.publishListChanges({
        onClientEvent: (listener) =>
          this.runtime.onClientEvent(listener, { consumesTerminalSideEffects: false }),
        changed: () => this.runtime.notifyRelayHostsChanged()
      }),
      mobileRelayHostCatalog?.publishRowChanges((hostId) =>
        this.runtime.notifyRelayHostRowsChanged(hostId)
      ),
      mobileRelayHostCatalog && (() => mobileRelayHostCatalog.disposeProjectCatalogs()),
      // Phones filter pending VM checkouts when they read; a change makes them read again.
      mobileRelayHostCatalog &&
        publishPendingVmCheckoutRepoChanges(pendingVmCheckouts, (repoId) =>
          this.runtime.notifyWorktreesChangedForRemoteClients(repoId)
        )
    ].filter((fn): fn is () => void => Boolean(fn))
    this.detachRelayHostsChanges = detachers.length
      ? () => detachers.forEach((detach) => detach())
      : null
    this.runtime.setPairedWorkspaceContextSource(this.mobileRelayHostCatalog)
  }

  protected listRelayedPhones(): DelegatedPhone[] | null {
    return relayedPhoneRoster(this.deviceRegistry, this.runtime.readMachineName())
  }

  // Phones first, so the sync cap never drops a phone for a relayed desktop/web client.
  private listRelayedDevices(environmentId: string): DelegatedPhone[] | null {
    const phones = this.listRelayedPhones()
    const devices = this.deviceRegistry?.listDevices() ?? []
    const name = this.runtime.readMachineName()
    return (
      phones && [...phones, ...this.relayedRuntimeClients.listFor(environmentId, devices, name)]
    )
  }

  getWebSocketEndpoint = (): string | null =>
    this.transports.find((t) => t.kind === 'websocket')?.endpoint ?? null

  protected validatePairingOfferPrerequisites(args: {
    address?: string | null
    createdByDeviceId?: string
  }): PairingOfferPrerequisites {
    return validatePairingOfferPrerequisites(
      {
        pairingInitializationFailure: this.pairingInitializationFailure,
        webSocketEndpoint: this.getWebSocketEndpoint(),
        deviceRegistry: this.deviceRegistry,
        e2eePublicKey: this.getE2EEPublicKey()
      },
      args
    )
  }

  createPairingOffer(args: {
    address?: string | null
    name?: string
    rotate?: boolean
    scope?: DeviceScope
    // Persist local-only policy on grants so reconnect cannot expose every interface; other callers default to network reach (STA-2370).
    reach?: RuntimePairingReach
    // Grant administrative permissions only at pairing, never as later device upgrades.
    grants?: readonly RuntimeDeviceGrant[]
    // Desktop UI only; absent keeps headless offers valid until scanned.
    offerTtlMs?: number
    // The paired client whose terminal asked; revoking it revokes the offer and whoever paired with it.
    createdByDeviceId?: string
    // Pre-allocated id for automatic Relay offers whose invite mints before persisting to orca-devices.json.
    deviceId?: string
    // A new offer beside any other (PendingOfferOptions).
    accountPhone?: AccountPhone
  }):
    | PairingOfferUnavailable
    | {
        available: true
        pairingUrl: string
        endpoint: string
        deviceId: string
        webClientUrl: string | null
        offerExpiresAt: number | null
      } {
    const prerequisites = this.validatePairingOfferPrerequisites(args)
    if (!prerequisites.available) {
      return prerequisites
    }
    const { endpoint, publicKeyB64, deviceRegistry } = prerequisites
    const deviceName = args.name ?? `CLI ${new Date().toLocaleDateString()}`
    const scope = args.scope ?? 'runtime'
    let device: TokenDeviceEntry
    try {
      const argsList = [
        deviceName,
        scope,
        args.reach ?? 'network',
        args.grants ?? [],
        {
          offerTtlMs: args.offerTtlMs,
          createdByDeviceId: args.createdByDeviceId,
          accountPhone: args.accountPhone,
          ...(args.deviceId ? { deviceId: args.deviceId } : {})
        }
      ] as const
      device = args.rotate
        ? deviceRegistry.rotatePendingDevice(...argsList)
        : args.accountPhone
          ? deviceRegistry.addDevice(...argsList)
          : deviceRegistry.getOrCreatePendingDevice(...argsList)
    } catch (error) {
      console.error('[runtime] Failed to persist pairing credential:', error)
      return pairingUnavailable('device_registry_unavailable', DEVICE_REGISTRY_UNAVAILABLE_GUIDANCE)
    }
    const pairingUrl = encodePairingOffer({
      v: PAIRING_OFFER_VERSION,
      endpoint,
      deviceToken: device.token,
      publicKeyB64,
      pairedDeviceId: device.deviceId,
      scope,
      ...(this.hostDescriptor && scope === 'runtime' ? { hostDescriptor: this.hostDescriptor } : {})
    })
    return {
      available: true,
      pairingUrl,
      endpoint,
      deviceId: device.deviceId,
      webClientUrl:
        this.webClientRoot && scope === 'runtime' ? createWebClientUrl(endpoint, pairingUrl) : null,
      offerExpiresAt: device.offerExpiresAt ?? null
    }
  }

  protected queueOrRetainRelayDeviceRevoke(deviceId: string, binding: RelayDeviceBinding): void {
    if (!this.queueRelayDeviceRevoke(binding)) {
      try {
        this.deviceRegistry?.setRelayBinding(deviceId, binding)
      } catch (error) {
        console.error('[runtime] Failed to retain an unrevoked Relay binding:', error)
      }
    }
  }
}
