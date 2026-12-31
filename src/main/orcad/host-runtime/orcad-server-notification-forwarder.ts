import { classifyRuntimeEnvironmentHost } from '#shared/remote-runtime/host-catalog/runtime-environment-host-kind'
import {
  getPreferredPairedRuntimeConnection,
  type KnownRuntimeEnvironment
} from '#shared/remote-runtime/host-catalog/runtime-environments'
import {
  listEnvironments,
  resolveEnvironment
} from '#shared/remote-runtime/host-store/runtime-environment-store'
import { RuntimeEnvironmentStoreError } from '#shared/remote-runtime/host-store/runtime-environment-store-records'
import { isRefusedByHost } from '#shared/older-versions/hosts-before'
import { sharedHostKey } from '#shared/remote-runtime/pairing/shared-host-keys'
import { pairedTeammateViewHost } from '#shared/remote-runtime/pairing/paired-teammate-views'
import type { RemoteRuntimeTransportSubscription } from '#shared/remote-runtime/requests/remote-runtime-subscription-contract'
import { unrefTimer } from '#shared/timers/unref-timer'
import { isPlainRecord } from '#shared/validation/plain-record'
import { watchRuntimeEnvironmentRegistry } from '../../runtime/environments/catalog/runtime-environment-preference'
import {
  callRuntimeEnvironment,
  subscribeRuntimeEnvironment
} from '../../runtime/environments/requests/runtime-environment-transport-routing'
import {
  parseRemoteNotificationEvent,
  RemoteNotificationStreamSession,
  type ForwardedServerNotificationTarget,
  type RemoteNotificationMissedReadAction,
  type RemoteNotificationWireEvent
} from '../../runtime/push/notifications/forwarded-server-notification'
import { livePushTargets } from '../../runtime/push/push-target-registry'
import type { DeviceRegistry } from '../../runtime/rpc/server/pairing/device-registry'

const RPC_TIMEOUT_MS = 15_000
const RETRY_BASE_MS = 2_000
const RETRY_MAX_MS = 60_000
const MAX_TIMEOUT_MS = 2_147_483_647
const BACKGROUND_PREPARATION = { background: true, wslStart: 'never' } as const

type ForwarderOptions = {
  userDataPath: string
  mobileNotifications: ForwardedServerNotificationTarget
  registry: Pick<DeviceRegistry, 'listDevices' | 'onPushRegistrationsChanged'>
  selfPublicKeyB64: string | null
}

function environmentPairingRevision(environment: KnownRuntimeEnvironment): number {
  return environment.pairingRevision ?? environment.createdAt
}

function environmentPairingKey(environment: KnownRuntimeEnvironment): string {
  const connection = getPreferredPairedRuntimeConnection(environment)
  // Exclude runtimeId: first contact and server restarts update it without changing the pairing.
  return `${environmentPairingRevision(environment)}\0${connection.endpoint}\0${connection.hostPublicKeyB64 ?? ''}`
}

function isForwardableSavedServer(
  environment: KnownRuntimeEnvironment,
  selfPublicKeyB64: string | null
): boolean {
  if (sharedHostKey(environment.id) || pairedTeammateViewHost(environment.id)) {
    return false
  }
  if (classifyRuntimeEnvironmentHost(environment).kind === 'wsl') {
    return false
  }
  const connection = getPreferredPairedRuntimeConnection(environment)
  if (selfPublicKeyB64 && connection.hostPublicKeyB64 === selfPublicKeyB64) {
    return false
  }
  return true
}

function parseMissedNotificationsReply(result: unknown): {
  events: RemoteNotificationWireEvent[]
  epoch: string | undefined
} {
  if (!isPlainRecord(result) || !Array.isArray(result.notifications)) {
    return { events: [], epoch: undefined }
  }
  const events: RemoteNotificationWireEvent[] = []
  for (const item of result.notifications) {
    const parsed = parseRemoteNotificationEvent(item)
    if (parsed) {
      events.push(parsed)
    }
  }
  const epoch =
    typeof result.epoch === 'string' && result.epoch.length > 0 ? result.epoch : undefined
  return { events, epoch }
}

class SavedServerNotificationStream {
  readonly pairingKey: string
  private readonly pairingRevision: number
  private readonly session: RemoteNotificationStreamSession
  private readonly abortController = new AbortController()
  private subscription: RemoteRuntimeTransportSubscription | null = null
  private retryTimer: ReturnType<typeof setTimeout> | undefined
  private retryDelayMs = 0
  private connecting = false
  private unsupported = false
  private stopped = false

  constructor(
    private readonly userDataPath: string,
    environment: KnownRuntimeEnvironment,
    target: ForwardedServerNotificationTarget
  ) {
    this.pairingKey = environmentPairingKey(environment)
    this.pairingRevision = environmentPairingRevision(environment)
    this.session = new RemoteNotificationStreamSession(environment.id, target)
    this.environmentId = environment.id
  }

  private readonly environmentId: string

  start(): void {
    if (!this.stopped) {
      void this.connect()
    }
  }

  stop(): void {
    if (this.stopped) {
      return
    }
    this.stopped = true
    clearTimeout(this.retryTimer)
    this.retryTimer = undefined
    this.abortController.abort()
    this.subscription?.close()
    this.subscription = null
    this.session.onDisconnected()
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.unsupported || this.retryTimer) {
      return
    }
    this.retryDelayMs = Math.min(Math.max(RETRY_BASE_MS, this.retryDelayMs * 2), RETRY_MAX_MS)
    const delayMs = this.retryDelayMs
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined
      void this.connect()
    }, delayMs)
    unrefTimer(this.retryTimer)
  }

  private async verifySavedEnvironment(): Promise<'exact' | 'retired' | 'retry'> {
    try {
      const resolved = await resolveEnvironment(this.userDataPath, this.environmentId)
      return resolved.id === this.environmentId &&
        environmentPairingRevision(resolved) === this.pairingRevision
        ? 'exact'
        : 'retired'
    } catch (error) {
      if (error instanceof RuntimeEnvironmentStoreError && error.code === 'invalid_argument') {
        return 'retired'
      }
      console.warn('[notifications] Failed to read saved server registry; retrying:', {
        environmentId: this.environmentId,
        error
      })
      return 'retry'
    }
  }

  private markUnsupported(): void {
    if (this.unsupported) {
      return
    }
    this.unsupported = true
    const active = this.subscription
    this.subscription = null
    active?.close()
    this.session.onDisconnected()
    console.warn(
      '[notifications] Saved server does not support notifications.subscribe; skipping until re-paired:',
      { environmentId: this.environmentId }
    )
  }

  private async connect(): Promise<void> {
    if (this.stopped || this.unsupported || this.connecting || this.subscription) {
      return
    }
    this.connecting = true
    let shouldReconnect = false
    try {
      const verification = await this.verifySavedEnvironment()
      if (this.stopped || verification === 'retired') {
        return
      }
      if (verification === 'retry') {
        shouldReconnect = true
        return
      }
      let closed = false
      let endedByFrame = false
      const isCurrent = (): boolean =>
        !this.stopped && !this.unsupported && !closed && !this.abortController.signal.aborted
      const finishForRetry = (byFrame: boolean): void => {
        if (closed) {
          return
        }
        closed = true
        if (byFrame) {
          endedByFrame = true
          const active = this.subscription
          this.subscription = null
          active?.close()
        } else {
          this.subscription = null
        }
        this.session.onDisconnected()
        if (!this.stopped && !this.unsupported) {
          if (this.connecting) {
            shouldReconnect = true
          } else {
            this.scheduleReconnect()
          }
        }
      }
      const subscription = await subscribeRuntimeEnvironment(
        this.userDataPath,
        this.environmentId,
        'notifications.subscribe',
        { includeDesktopSuppressed: true },
        RPC_TIMEOUT_MS,
        {
          onEvent: (payload) => {
            if (!isCurrent() || payload.type !== 'response') {
              return
            }
            if (!payload.response.ok) {
              if (isRefusedByHost(payload.response.error)) {
                closed = true
                endedByFrame = true
                this.markUnsupported()
              } else {
                finishForRetry(true)
              }
              return
            }
            this.handleStreamResult(payload.response.result, () => finishForRetry(true))
          },
          onClose: () => {
            if (!endedByFrame) {
              finishForRetry(false)
            }
          }
        },
        isCurrent,
        this.abortController.signal,
        BACKGROUND_PREPARATION
      )
      if (this.stopped || this.unsupported) {
        subscription.close()
        return
      }
      if (closed) {
        subscription.close()
        shouldReconnect = true
        return
      }
      this.subscription = subscription
    } catch (error) {
      if (isRefusedByHost(error)) {
        this.markUnsupported()
        return
      }
      if (!this.stopped) {
        console.warn('[notifications] Failed to subscribe to saved server notifications:', {
          environmentId: this.environmentId,
          error
        })
        shouldReconnect = true
      }
    } finally {
      this.connecting = false
      if (shouldReconnect && !this.stopped && !this.unsupported && !this.subscription) {
        this.scheduleReconnect()
      }
    }
  }

  private handleStreamResult(result: unknown, teardownForRetry: () => void): void {
    if (!isPlainRecord(result) || typeof result.type !== 'string') {
      return
    }
    if (result.type === 'ready') {
      this.retryDelayMs = 0
      const epoch =
        typeof result.epoch === 'string' && result.epoch.length > 0 ? result.epoch : undefined
      const action = this.session.onReady(epoch)
      void this.runMissedRead(action)
      return
    }
    if (result.type === 'end' || result.type === 'error') {
      // Shared-control non-channel streams and raw transports do not invoke onClose on end/error frames.
      teardownForRetry()
      return
    }
    const event = parseRemoteNotificationEvent(result)
    if (event) {
      this.session.onLiveEvent(event)
    }
  }

  private async runMissedRead(action: RemoteNotificationMissedReadAction): Promise<void> {
    try {
      const response = await callRuntimeEnvironment(
        this.userDataPath,
        this.environmentId,
        'notifications.getMissedSince',
        {
          lastSeenSeq: action.mode === 'seed' ? 0 : action.lastSeenSeq,
          ...(action.epoch ? { epoch: action.epoch } : {}),
          includeDesktopSuppressed: true
        },
        RPC_TIMEOUT_MS,
        this.pairingRevision,
        undefined,
        {
          background: true,
          signal: this.abortController.signal,
          preparation: BACKGROUND_PREPARATION
        }
      )
      if (this.stopped) {
        return
      }
      if (!response.ok) {
        console.warn('[notifications] Failed to catch up missed server notifications:', {
          environmentId: this.environmentId,
          code: response.error.code,
          message: response.error.message
        })
        this.session.failMissedRead(action.generation)
        return
      }
      const { events, epoch } = parseMissedNotificationsReply(response.result)
      this.session.completeMissedRead(action.generation, events, epoch)
    } catch (error) {
      if (!this.stopped) {
        console.warn('[notifications] Missed server notification catch-up threw:', {
          environmentId: this.environmentId,
          error
        })
        this.session.failMissedRead(action.generation)
      }
    }
  }
}

/**
 * Subscribes a headless orcad host to its saved servers' notification streams whenever at least
 * one paired phone holds a live push registration, and tears everything down when none remain.
 */
export class OrcadServerNotificationForwarder {
  private readonly streams = new Map<string, SavedServerNotificationStream>()
  private stopPushWatch: (() => void) | null = null
  private stopRegistryWatch: (() => void) | null = null
  private expiryTimer: ReturnType<typeof setTimeout> | undefined
  private reconcileRetryTimer: ReturnType<typeof setTimeout> | undefined
  private reconcileRetryMs = 0
  private reconciling = false
  private reconcileRequested = false
  private active = false
  private stopped = false

  constructor(private readonly options: ForwarderOptions) {}

  start(): void {
    if (this.stopped) {
      return
    }
    this.stopPushWatch ??= this.options.registry.onPushRegistrationsChanged(() =>
      this.syncActivation()
    )
    this.syncActivation()
  }

  stop(): void {
    if (this.stopped) {
      return
    }
    this.stopped = true
    this.stopPushWatch?.()
    this.stopPushWatch = null
    this.deactivate()
  }

  private syncActivation(): void {
    if (this.stopped) {
      return
    }
    clearTimeout(this.expiryTimer)
    this.expiryTimer = undefined
    const now = Date.now()
    const targets = livePushTargets(this.options.registry.listDevices(), now)
    if (targets.length === 0) {
      this.deactivate()
      return
    }
    const maxExpiresAt = targets.reduce(
      (latest, target) => Math.max(latest, target.registration.expiresAt),
      now
    )
    this.expiryTimer = setTimeout(
      () => {
        this.expiryTimer = undefined
        this.syncActivation()
      },
      Math.min(Math.max(1_000, maxExpiresAt - now + 1_000), MAX_TIMEOUT_MS)
    )
    unrefTimer(this.expiryTimer)
    if (!this.active) {
      this.active = true
      this.stopRegistryWatch = watchRuntimeEnvironmentRegistry(
        this.options.userDataPath,
        () => this.requestReconcile(),
        'Saved server notification forwarder',
        { deferInitialBind: true }
      )
    }
    this.requestReconcile()
  }

  private deactivate(): void {
    this.active = false
    clearTimeout(this.expiryTimer)
    this.expiryTimer = undefined
    clearTimeout(this.reconcileRetryTimer)
    this.reconcileRetryTimer = undefined
    this.reconcileRetryMs = 0
    this.reconcileRequested = false
    this.stopRegistryWatch?.()
    this.stopRegistryWatch = null
    for (const stream of this.streams.values()) {
      stream.stop()
    }
    this.streams.clear()
  }

  private requestReconcile(): void {
    if (this.stopped || !this.active) {
      return
    }
    this.reconcileRequested = true
    if (!this.reconciling) {
      void this.runReconcileLoop()
    }
  }

  private scheduleReconcileRetry(): void {
    if (this.stopped || !this.active || this.reconcileRetryTimer) {
      return
    }
    this.reconcileRetryMs = Math.min(
      Math.max(RETRY_BASE_MS, this.reconcileRetryMs * 2),
      RETRY_MAX_MS
    )
    this.reconcileRetryTimer = setTimeout(() => {
      this.reconcileRetryTimer = undefined
      this.requestReconcile()
    }, this.reconcileRetryMs)
    unrefTimer(this.reconcileRetryTimer)
  }

  private async runReconcileLoop(): Promise<void> {
    this.reconciling = true
    try {
      while (this.reconcileRequested && this.active && !this.stopped) {
        this.reconcileRequested = false
        try {
          await this.reconcileOnce()
          this.reconcileRetryMs = 0
          clearTimeout(this.reconcileRetryTimer)
          this.reconcileRetryTimer = undefined
        } catch (error) {
          console.warn('[notifications] Failed to reconcile saved server streams:', error)
          this.scheduleReconcileRetry()
        }
      }
    } finally {
      this.reconciling = false
    }
  }

  private async reconcileOnce(): Promise<void> {
    const environments = await listEnvironments(this.options.userDataPath)
    if (this.stopped || !this.active) {
      return
    }
    const eligible = new Map<string, KnownRuntimeEnvironment>()
    for (const environment of environments) {
      if (isForwardableSavedServer(environment, this.options.selfPublicKeyB64)) {
        eligible.set(environment.id, environment)
      }
    }
    for (const [environmentId, stream] of this.streams) {
      const next = eligible.get(environmentId)
      if (!next || environmentPairingKey(next) !== stream.pairingKey) {
        stream.stop()
        this.streams.delete(environmentId)
      }
    }
    for (const [environmentId, environment] of eligible) {
      if (this.streams.has(environmentId)) {
        continue
      }
      const stream = new SavedServerNotificationStream(
        this.options.userDataPath,
        environment,
        this.options.mobileNotifications
      )
      this.streams.set(environmentId, stream)
      stream.start()
    }
  }
}
