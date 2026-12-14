// Push authenticates with host keys, independent of cloud sign-in; retain gateway registrations and durable cleanup for accountless hosts too.
import type {
  MobilePushTestResult,
  MobilePushRegisterInput,
  MobilePushRegisterResult,
  MobilePushPlatform
} from '../../../shared/notifications/mobile-push-contract'
import { runKeyedSerializedOperation } from '../../../shared/concurrency/keyed-serialized-operations'
import type { DeviceScope } from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { DeviceRegistry } from '../rpc/server/pairing/device-registry'
import type { TopoRuntimeService } from '../topo-runtime'
import type { TopoRuntimeRpcServer } from '../rpc/server/runtime-rpc'
import { PushDispatcher, type PushCoverageRequest } from './push-dispatcher'
import { PushBadgeSync } from './push-badge-sync'
import type { ExecutionHostPushCoverage } from './push-burst-slots'
import { mobilePushTokenDigest } from './push-token-digest'
import {
  storeDevicePushRegistration,
  unregisterDevicePushRegistration,
  unregisterLinkedPushAnchor
} from './linked-push-anchor'
import { sendMobilePushTestNotification } from './push-test-result'
import { PushGatewayClient } from './push-gateway-client'
import { PushRegisterThrottle } from './push-register-throttle'
import {
  readMobilePushDeliveryMode,
  type MobilePushDeliveryMode
} from './mobile-push-delivery-policy'
import type { PushUnregisterOutbox } from './push-unregister-outbox'

const OUTBOX_RETRY_BASE_MS = 30_000
const OUTBOX_RETRY_MAX_MS = 10 * 60_000

// A phone registers on its own paired 'mobile' row; a browser tab registers on the 'runtime' row
// its own tunnel connection paired (the forked device key proving that tab), never the other's.
function isPushEligibleDeviceScope(
  scope: DeviceScope | undefined,
  platform: MobilePushPlatform
): boolean {
  return platform === 'web' ? scope === 'runtime' : scope === 'mobile'
}

type DesktopPushServiceOptions = {
  runtime: TopoRuntimeService
  runtimeRpc: TopoRuntimeRpcServer
  gatewayUrl: string
  /** Inject a gateway client for tests. */
  client?: PushGatewayClient
  /** Inject outbox backoff scheduling for tests. */
  scheduleRetry?: (run: () => void, delayMs: number) => void
  /** Inject the per-device registration bucket for tests. */
  registerThrottle?: PushRegisterThrottle
  /** Asks a mirrored session's execution host which of this host's phones it pushes itself. */
  coverage?: ExecutionHostPushCoverage
}

export class DesktopPushService {
  private readonly runtime: TopoRuntimeService
  private readonly runtimeRpc: TopoRuntimeRpcServer
  private readonly registry: DeviceRegistry
  private readonly outbox: PushUnregisterOutbox
  private readonly client: PushGatewayClient
  private readonly dispatcher: PushDispatcher
  private readonly badgeSync: PushBadgeSync
  private readonly deliveryMode: MobilePushDeliveryMode
  private readonly registerThrottle: PushRegisterThrottle
  private readonly scheduleRetry: (run: () => void, delayMs: number) => void
  private unsubscribe: (() => void) | null = null
  private flushLoop: Promise<void> | null = null
  private flushRequested = false
  private retryArmed = false
  private retryDelayMs = OUTBOX_RETRY_BASE_MS
  private stopped = false
  private readonly deviceOperations = new Map<string, Promise<void>>()

  private constructor(
    options: DesktopPushServiceOptions,
    registry: DeviceRegistry,
    client: PushGatewayClient
  ) {
    this.runtime = options.runtime
    this.runtimeRpc = options.runtimeRpc
    this.registry = registry
    this.client = client
    this.outbox = options.runtimeRpc.getPushUnregisterOutbox()
    this.deliveryMode = readMobilePushDeliveryMode()
    this.badgeSync = new PushBadgeSync({ client, registry, runtime: options.runtime })
    this.dispatcher = new PushDispatcher({
      client,
      registry,
      deliveryMode: this.deliveryMode,
      coverage: options.coverage,
      onRegistrationsDropped: () => this.badgeSync.noteRegistrationsChanged()
    })
    this.registerThrottle = options.registerThrottle ?? new PushRegisterThrottle()
    this.scheduleRetry =
      options.scheduleRetry ??
      ((run, delayMs) => {
        // Why: a queued gateway delete must never hold the app open at quit.
        setTimeout(run, delayMs).unref?.()
      })
  }

  /** Returns null when the mobile runtime never came up, so there is nothing to push for. */
  static create(options: DesktopPushServiceOptions): DesktopPushService | null {
    const keypair = options.runtimeRpc.getE2EEKeypair()
    const registry = options.runtimeRpc.getDeviceRegistry()
    if (!keypair || !registry) {
      return null
    }
    const client =
      options.client ?? new PushGatewayClient({ gatewayUrl: options.gatewayUrl, keypair })
    return new DesktopPushService(options, registry, client)
  }

  start(): void {
    this.stopped = false
    this.dispatcher.start()
    this.runtime.setMobilePushRegistrar(this)
    this.unsubscribe = this.runtime.onNotificationDispatched((event) => {
      this.dispatcher.enqueue(event)
    })
    if (this.deliveryMode !== 'disabled') {
      this.badgeSync.start()
    }
    // Unpairing queues a delete without going through this service; drain on that too.
    this.runtimeRpc.setOnPushUnregisterQueued(() => {
      void this.flushUnregisterOutbox()
    })
    // Deletes queued while the gateway was unreachable — including across restarts.
    void this.flushUnregisterOutbox()
  }

  stop(): void {
    this.stopped = true
    this.dispatcher.stop()
    this.unsubscribe?.()
    this.unsubscribe = null
    this.badgeSync.stop()
    this.runtimeRpc.setOnPushUnregisterQueued(null)
    this.runtime.setMobilePushRegistrar(null)
  }

  test(deviceId: string): Promise<MobilePushTestResult> {
    const device = this.registry.getDevice(deviceId)
    return sendMobilePushTestNotification({
      client: this.client,
      registration: device?.pushRegistration,
      isMobile: device?.scope === 'mobile',
      active: !this.stopped && this.deliveryMode !== 'disabled'
    })
  }

  async register(input: MobilePushRegisterInput): Promise<MobilePushRegisterResult> {
    if (this.deliveryMode === 'disabled') {
      return { registered: false, reason: 'gateway_rejected' }
    }
    if (!isPushEligibleDeviceScope(this.registry.getDevice(input.deviceId)?.scope, input.platform)) {
      return { registered: false, reason: 'not_mobile' }
    }
    // Only registration needs a bucket; unregister is a lookup or one delete per successful register.
    if (!this.registerThrottle.allow(input.deviceId)) {
      return { registered: false, reason: 'throttled' }
    }
    const result = await runKeyedSerializedOperation(this.deviceOperations, input.deviceId, () =>
      this.registerAfterCleanup(input)
    )
    if (result.registered) {
      await this.cleanLinkedAnchor(
        input.deviceId,
        mobilePushTokenDigest(input),
        'same-token'
      ).catch((error: unknown) =>
        console.warn('[push] Failed to clean up superseded anchor push registration:', error)
      )
    }
    return result
  }

  private async registerAfterCleanup(
    input: MobilePushRegisterInput
  ): Promise<MobilePushRegisterResult> {
    if (this.outbox.isUnreadable()) {
      return { registered: false, reason: 'registration_storage_failed' }
    }
    // A stable gateway ID must not inherit a delete from an earlier registration.
    for (const item of this.outbox.pending().filter((entry) => entry.deviceId === input.deviceId)) {
      if (!(await this.deleteQueued(item.reqId, item.registrationId))) {
        this.scheduleFlushRetry()
        return { registered: false, reason: 'gateway_unreachable' }
      }
    }
    if (!isPushEligibleDeviceScope(this.registry.getDevice(input.deviceId)?.scope, input.platform)) {
      return { registered: false, reason: 'not_mobile' }
    }
    if (this.stopped) {
      return { registered: false, reason: 'gateway_unreachable' }
    }
    const previous = this.registry.getDevice(input.deviceId)?.pushRegistration
    const result = await this.client.registerDevice(input)
    if (!result.ok) {
      return {
        registered: false,
        reason: result.reason === 'unreachable' ? 'gateway_unreachable' : 'gateway_rejected'
      }
    }
    const failure = storeDevicePushRegistration(this.registry, input, result.registrationId)
    if (failure) {
      // Gateway accepted an unstorable token; durably queue deletion rather than leak it.
      this.outbox.enqueue({ registrationId: result.registrationId, deviceId: input.deviceId })
    }
    void this.flushUnregisterOutbox()
    if (!failure) {
      this.badgeSync.noteRegistered(result.registrationId, input, previous)
    }
    return failure
      ? { registered: false, reason: failure }
      : { registered: true, registrationId: result.registrationId }
  }

  coveredTokenDigests(request: PushCoverageRequest): Promise<string[]> {
    return this.dispatcher.coveredTokenDigests(request)
  }

  async unregister(deviceId: string): Promise<{ unregistered: boolean }> {
    const onFlush = () => void this.flushUnregisterOutbox()
    const primary = await runKeyedSerializedOperation(this.deviceOperations, deviceId, async () =>
      unregisterDevicePushRegistration({
        registry: this.registry,
        outbox: this.outbox,
        deviceId,
        onFlush
      })
    )
    const anchorUnregistered = await this.cleanLinkedAnchor(
      deviceId,
      primary.tokenDigest,
      'opt-out'
    )
    return { unregistered: primary.unregistered || anchorUnregistered }
  }

  private cleanLinkedAnchor(
    deviceId: string,
    forkTokenDigest: string | undefined,
    mode: 'same-token' | 'opt-out'
  ): Promise<boolean> {
    return unregisterLinkedPushAnchor({
      deviceOperations: this.deviceOperations,
      registry: this.registry,
      outbox: this.outbox,
      deviceId,
      forkTokenDigest,
      mode,
      onFlush: () => void this.flushUnregisterOutbox()
    })
  }

  /** Joining an in-flight drain still waits for the item this call queued. */
  async flushUnregisterOutbox(): Promise<void> {
    if (this.stopped) {
      return
    }
    // Badges reach only a phone's newest row, so a removed row hands them to another one.
    this.badgeSync.request()
    this.flushRequested = true
    this.flushLoop ??= this.runFlushLoop()
    await this.flushLoop
  }

  private async runFlushLoop(): Promise<void> {
    try {
      while (this.flushRequested && !this.stopped) {
        // Cleared before the pass, so a delete queued mid-drain earns another one.
        this.flushRequested = false
        if (await this.drainPending()) {
          this.scheduleFlushRetry()
        } else {
          this.retryDelayMs = OUTBOX_RETRY_BASE_MS
        }
      }
    } finally {
      // Clear ownership before the runner settles, so a late request starts a new drain.
      this.flushLoop = null
    }
  }

  /** Returns true when the pass left behind an item the gateway may still accept. */
  private async drainPending(): Promise<boolean> {
    let retryable = false
    // Every enqueue requests a flush; the outer loop owns work added during this pass.
    for (const item of this.outbox.pending()) {
      try {
        const deleted = await runKeyedSerializedOperation(
          this.deviceOperations,
          item.deviceId,
          () => {
            // Failed local removal must not delete a still-attached gateway registration.
            if (
              this.registry.getDevice(item.deviceId)?.pushRegistration?.registrationId ===
              item.registrationId
            ) {
              return Promise.resolve(false)
            }
            return this.deleteQueued(item.reqId, item.registrationId)
          }
        )
        if (!deleted) {
          retryable = true
        }
      } catch (error) {
        // One bad delete must not strand the rest of the queue.
        console.warn('[push] Failed to drain the push unregister outbox:', error)
        retryable = true
      }
    }
    return retryable
  }

  private async deleteQueued(reqId: string, registrationId: string): Promise<boolean> {
    if (!this.outbox.pending().some((item) => item.reqId === reqId)) {
      return true
    }
    const deleted = await this.client.deleteDevice(registrationId)
    if (!deleted) {
      return false
    }
    this.outbox.remove(reqId)
    return true
  }

  private scheduleFlushRetry(): void {
    if (this.retryArmed || this.stopped) {
      return
    }
    this.retryArmed = true
    const delayMs = this.retryDelayMs
    this.retryDelayMs = Math.min(delayMs * 2, OUTBOX_RETRY_MAX_MS)
    this.scheduleRetry(() => {
      this.retryArmed = false
      void this.flushUnregisterOutbox()
    }, delayMs)
  }
}
