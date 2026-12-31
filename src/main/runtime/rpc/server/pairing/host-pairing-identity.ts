import type { RuntimeHostDescriptor } from '#shared/remote-runtime/host-status/runtime-host-descriptor'
import { botSharedWithAccount } from '../../../../bots/team-share/bot-share-access'
import { teamSharingOn } from '../../../../bots/team-share/team-sharing-switch'
import {
  ensureHostInstanceIdentity,
  type HostIdentityOutcome
} from '../../../host-instance-identity'
import { publishHostDescriptor } from '../../../hosts/platform-probe/host-descriptor'
import type { RuntimeBotsPart } from '../../../agent-session/runtime-bots-part'
import type { RuntimeHostPart } from '../../../construction/runtime-host-part'
import type { RuntimeBrowserPart } from '../../../browser/runtime-browser-part'
import type { RuntimeEventsPart } from '../../../events/runtime-events-part'
import type {
  WebhookAuthSnapshotCheck,
  WebhookDeviceAuthProvider
} from '../../../events/outbound-webhooks/outbound-webhook-service'
import {
  DEVICE_REGISTRY_UNAVAILABLE_GUIDANCE,
  E2EE_KEY_UNAVAILABLE_GUIDANCE,
  pairingUnavailable,
  type PairingIdentityInitialization,
  type PairingOfferUnavailable
} from '../runtime-rpc-pairing-types'
import { setThisComputerKey } from '../../../../phone-account-access/this-computer-key'
import { BotShareDeviceStore } from './bot-share-device-store'
import { isPairedRemoteClientDevice } from './device-entry'
import { DeviceRegistry } from './device-registry'
import { hasPersistedPairedRemoteClients } from './device-registry-file-read'
import type { PairedDevicesChange } from './device-registry-store'
import { loadOrCreateE2EEKeypair, type E2EEKeypair } from './e2ee-keypair'

type HostPairingIdentityDeps = {
  userDataPath: string
  enableWebSocket: boolean
  runtime: {
    parts: {
      bots: Pick<RuntimeBotsPart, 'records' | 'phoneAccess'>
      host: Pick<RuntimeHostPart, 'getRuntimeId'>
      browser: Pick<RuntimeBrowserPart, 'republishClientHostedBrowserRows'>
      events: Pick<RuntimeEventsPart, 'outboundWebhooks'>
    }
  }
  pairedDevicesChanged: (change: PairedDevicesChange) => void
}

/** Who this host is to paired clients: its key, the devices it admits, and what it calls itself. */
export class HostPairingIdentity {
  private registry: DeviceRegistry | null = null
  private shareDevices: BotShareDeviceStore | null = null
  private keypair: E2EEKeypair | null = null
  private failure: PairingOfferUnavailable | null = null
  private descriptor: RuntimeHostDescriptor | null = null
  private identityGeneration = 0
  private authRevision = 0
  private pendingWebhookAuth: {
    promise: Promise<WebhookAuthSnapshotCheck>
    started: boolean
  } | null = null
  private nextWebhookAuth: Promise<WebhookAuthSnapshotCheck> | null = null

  constructor(private readonly deps: HostPairingIdentityDeps) {}

  get deviceRegistry(): DeviceRegistry | null {
    return this.registry
  }

  get botShareDevices(): BotShareDeviceStore | null {
    return this.shareDevices
  }

  get e2eeKeypair(): E2EEKeypair | null {
    return this.keypair
  }

  get publicKeyB64(): string | null {
    return this.keypair?.publicKeyB64 ?? null
  }

  get initializationFailure(): PairingOfferUnavailable | null {
    return this.failure
  }

  get hostDescriptor(): RuntimeHostDescriptor | null {
    return this.descriptor
  }

  readonly hasPairedRemoteClients = (): boolean | Promise<boolean> =>
    this.registry
      ? this.registry.listDevices({ fresh: true }).some(isPairedRemoteClientDevice)
      : this.deps.enableWebSocket && !this.failure
        ? hasPersistedPairedRemoteClients(this.deps.userDataPath)
        : false

  publishDescriptor(descriptor: RuntimeHostDescriptor | null): void {
    this.descriptor = descriptor
    publishHostDescriptor(this.deps.runtime.parts.host.getRuntimeId(), descriptor)
  }

  withdrawDescriptor(): void {
    if (this.descriptor) {
      publishHostDescriptor(this.deps.runtime.parts.host.getRuntimeId(), null)
    }
  }

  /** Reads the pairing identity and serves it (or its failure) from here on. */
  load(): PairingIdentityInitialization {
    const identity = this.initialize()
    const loadIdentityGeneration = ++this.identityGeneration
    const loadAuthRevision = ++this.authRevision
    this.pendingWebhookAuth = null
    this.nextWebhookAuth = null
    this.registry = identity.ok ? identity.deviceRegistry : null
    this.shareDevices = identity.ok ? identity.botShareDevices : null
    this.keypair = identity.ok ? identity.e2eeKeypair : null
    setThisComputerKey(this.publicKeyB64)
    this.failure = identity.ok ? null : identity.failure

    const startFreshWebhookAuth = (): Promise<WebhookAuthSnapshotCheck> => {
      const capturedIdentityGeneration = this.identityGeneration
      const capturedRegistry = this.registry
      const slot: { started: boolean; promise: Promise<WebhookAuthSnapshotCheck> } = {
        started: false,
        promise: Promise.resolve({
          generation: this.authRevision,
          statusFor: () => 'indeterminate'
        })
      }
      const run = (async (): Promise<WebhookAuthSnapshotCheck> => {
        // Coalesce callers arriving in the same turn, then mark started so later callers never reuse a pre-edit readFile.
        await Promise.resolve()
        slot.started = true
        if (!capturedRegistry || !capturedRegistry.isReadable()) {
          return { generation: this.authRevision, statusFor: () => 'indeterminate' }
        }
        const snapshot = await capturedRegistry.readWebhookAuthSnapshotAsync()
        if (
          this.identityGeneration !== capturedIdentityGeneration ||
          this.registry !== capturedRegistry
        ) {
          return { generation: this.authRevision, statusFor: () => 'indeterminate' }
        }
        return { generation: this.authRevision, statusFor: snapshot.statusFor }
      })().finally(() => {
        if (this.pendingWebhookAuth === slot) {
          this.pendingWebhookAuth = null
        }
      })
      slot.promise = run
      this.pendingWebhookAuth = slot
      return run
    }

    const readWebhookAuthSnapshot = (): Promise<WebhookAuthSnapshotCheck> => {
      if (this.pendingWebhookAuth) {
        if (!this.pendingWebhookAuth.started) {
          return this.pendingWebhookAuth.promise
        }
        if (this.nextWebhookAuth) {
          return this.nextWebhookAuth
        }
        const inFlight = this.pendingWebhookAuth.promise
        const queued = inFlight.then(
          () => {
            if (this.nextWebhookAuth === queued) {
              this.nextWebhookAuth = null
            }
            return readWebhookAuthSnapshot()
          },
          () => {
            if (this.nextWebhookAuth === queued) {
              this.nextWebhookAuth = null
            }
            return readWebhookAuthSnapshot()
          }
        )
        this.nextWebhookAuth = queued
        return queued
      }
      return startFreshWebhookAuth()
    }

    const authProvider: WebhookDeviceAuthProvider = {
      getRevision: () => this.authRevision,
      peekStatus: (deviceId: string) => {
        const registry = this.registry
        return registry ? registry.peekWebhookDeviceStatus(deviceId) : 'indeterminate'
      },
      readFreshSnapshot: readWebhookAuthSnapshot
    }

    // Install unified pairing auth provider; changes synchronously fence in-flight work before persisting.
    this.deps.runtime.parts.events.outboundWebhooks.setDeviceAuthorizer(authProvider)
    if (this.registry?.isReadable() && this.identityGeneration === loadIdentityGeneration) {
      void this.deps.runtime.parts.events.outboundWebhooks
        .reconcileDeviceAccess(loadAuthRevision)
        .catch((error) => {
          console.warn('[outbound-webhooks] Startup device reconciliation failed:', error)
        })
    }
    this.registry?.setOnPairedDevicesChanged((change) => {
      if (!change.labelOnly) {
        const nextRevision = ++this.authRevision
        this.pendingWebhookAuth = null
        this.nextWebhookAuth = null
        this.deps.runtime.parts.events.outboundWebhooks.notePairingStateChanged(nextRevision)
        this.deps.runtime.parts.browser.republishClientHostedBrowserRows()
        if (this.registry?.isReadable()) {
          void this.deps.runtime.parts.events.outboundWebhooks
            .reconcileDeviceAccess(nextRevision)
            .catch((error) => {
              console.warn('[outbound-webhooks] Device change reconciliation failed:', error)
            })
        }
      }
      this.deps.pairedDevicesChanged(change)
    })
    this.deps.runtime.parts.browser.republishClientHostedBrowserRows()
    return identity
  }

  private initialize(): PairingIdentityInitialization {
    const { userDataPath, runtime } = this.deps
    try {
      logHostIdentityOutcome(ensureHostInstanceIdentity(userDataPath))
    } catch (error) {
      // A rotation that started but could not finish must not be served; the next start finishes it.
      console.error('[runtime] Failed to finish rotating the pairing identity:', error)
      return {
        ok: false,
        failure: pairingUnavailable('e2ee_key_unavailable', E2EE_KEY_UNAVAILABLE_GUIDANCE)
      }
    }
    let deviceRegistry: DeviceRegistry
    try {
      deviceRegistry = new DeviceRegistry(userDataPath)
    } catch (error) {
      console.error('[runtime] Failed to initialize pairing registry:', error)
      return {
        ok: false,
        failure: pairingUnavailable(
          'device_registry_unavailable',
          DEVICE_REGISTRY_UNAVAILABLE_GUIDANCE
        )
      }
    }
    let e2eeKeypair: E2EEKeypair
    try {
      e2eeKeypair = loadOrCreateE2EEKeypair(userDataPath)
    } catch (error) {
      console.error('[runtime] Failed to initialize E2EE identity:', error)
      return {
        ok: false,
        failure: pairingUnavailable('e2ee_key_unavailable', E2EE_KEY_UNAVAILABLE_GUIDANCE)
      }
    }
    // Read beside the registry, so an identity reset that wipes one wipes both.
    return {
      ok: true,
      deviceRegistry,
      botShareDevices: new BotShareDeviceStore(
        userDataPath,
        // Off, no teammate's device signs in or acts; its row stays stored.
        (device) =>
          teamSharingOn() &&
          botSharedWithAccount(runtime.parts.bots.records.list(), device) &&
          !runtime.parts.bots.phoneAccess?.teammates.hasEnded(device.accountPhone?.sessionId ?? '')
      ),
      e2eeKeypair
    }
  }
}

function logHostIdentityOutcome(outcome: HostIdentityOutcome): void {
  if (outcome.kind === 'kept') {
    console.error(
      '[runtime] Could not apply ORCA_INSTANCE_ID; serving the existing pairing identity unchanged. Orca retries on the next start.',
      outcome.error
    )
  } else if (outcome.kind === 'rotated' && outcome.reason === 'instance_changed') {
    // Loud on purpose: a value that changes on every start would un-pair clients each time.
    console.error(
      '[runtime] ORCA_INSTANCE_ID differs from the value recorded with this pairing identity, so Orca created a new identity and removed all paired devices. Clients must pair with this host again. If this host was not copied, set ORCA_INSTANCE_ID to a value that stays the same across restarts.'
    )
  } else if (outcome.kind === 'rotated') {
    console.error(
      '[runtime] Finished an interrupted pairing identity rotation. Clients must pair with this host again.'
    )
  }
}
