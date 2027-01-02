import { isRefusedByHost } from '#shared/older-versions/hosts-before'
import {
  getPreferredPairedRuntimeConnection,
  type KnownRuntimeEnvironment
} from '#shared/remote-runtime/host-catalog/runtime-environments'
import { resolveEnvironment } from '#shared/remote-runtime/host-store/runtime-environment-store'
import { RuntimeEnvironmentStoreError } from '#shared/remote-runtime/host-store/runtime-environment-store-records'
import type { RemoteRuntimeTransportSubscription } from '#shared/remote-runtime/requests/remote-runtime-subscription-contract'
import { unrefTimer } from '#shared/timers/unref-timer'
import { isPlainRecord } from '#shared/validation/plain-record'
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

const RPC_TIMEOUT_MS = 15_000
const RETRY_BASE_MS = 2_000
const RETRY_MAX_MS = 60_000
const BACKGROUND_PREPARATION = { background: true, wslStart: 'never' } as const

function environmentPairingRevision(environment: KnownRuntimeEnvironment): number {
  return environment.pairingRevision ?? environment.createdAt
}

export function environmentPairingKey(environment: KnownRuntimeEnvironment): string {
  const connection = getPreferredPairedRuntimeConnection(environment)
  // Exclude runtimeId: first contact and server restarts update it without changing the pairing.
  return `${environmentPairingRevision(environment)}\0${connection.endpoint}\0${connection.hostPublicKeyB64 ?? ''}`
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

/** Maintains one saved server's `notifications.subscribe` stream and catch-up retries. */
export class SavedServerNotificationStream {
  readonly pairingKey: string
  private readonly environmentId: string
  private readonly pairingRevision: number
  private readonly session: RemoteNotificationStreamSession
  private readonly abortController = new AbortController()
  private subscription: RemoteRuntimeTransportSubscription | null = null
  private retryTimer: ReturnType<typeof setTimeout> | undefined
  private retryDelayMs = 0
  private missedReadRetryTimer: ReturnType<typeof setTimeout> | undefined
  private missedReadRetryDelayMs = 0
  private missedReadUnsupported = false
  private activeMissedReadGeneration = 0
  private connecting = false
  private unsupported = false
  private stopped = false

  constructor(
    private readonly userDataPath: string,
    environment: KnownRuntimeEnvironment,
    target: ForwardedServerNotificationTarget
  ) {
    this.pairingKey = environmentPairingKey(environment)
    this.environmentId = environment.id
    this.pairingRevision = environmentPairingRevision(environment)
    this.session = new RemoteNotificationStreamSession(environment.id, target)
  }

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
    this.invalidateMissedRead()
    this.abortController.abort()
    this.subscription?.close()
    this.subscription = null
    this.session.onDisconnected()
  }

  private clearMissedReadRetry(): void {
    clearTimeout(this.missedReadRetryTimer)
    this.missedReadRetryTimer = undefined
    this.missedReadRetryDelayMs = 0
  }

  private invalidateMissedRead(): void {
    this.activeMissedReadGeneration = 0
    this.clearMissedReadRetry()
  }

  private scheduleMissedReadRetry(action: RemoteNotificationMissedReadAction): void {
    if (
      this.stopped ||
      this.unsupported ||
      this.missedReadUnsupported ||
      this.missedReadRetryTimer
    ) {
      return
    }
    this.missedReadRetryDelayMs = Math.min(
      Math.max(RETRY_BASE_MS, this.missedReadRetryDelayMs * 2),
      RETRY_MAX_MS
    )
    const delayMs = this.missedReadRetryDelayMs
    this.missedReadRetryTimer = setTimeout(() => {
      this.missedReadRetryTimer = undefined
      void this.runMissedRead(action)
    }, delayMs)
    unrefTimer(this.missedReadRetryTimer)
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
    this.invalidateMissedRead()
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
        this.invalidateMissedRead()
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
      this.invalidateMissedRead()
      const epoch =
        typeof result.epoch === 'string' && result.epoch.length > 0 ? result.epoch : undefined
      const action = this.session.onReady(epoch)
      this.activeMissedReadGeneration = action.generation
      if (this.missedReadUnsupported) {
        this.activeMissedReadGeneration = 0
        this.session.failMissedRead(action.generation, { retryable: false })
        return
      }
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
      if (this.stopped || action.generation !== this.activeMissedReadGeneration) {
        return
      }
      if (!response.ok) {
        if (isRefusedByHost(response.error)) {
          this.missedReadUnsupported = true
          this.invalidateMissedRead()
          this.session.failMissedRead(action.generation, { retryable: false })
          return
        }
        console.warn('[notifications] Failed to catch up missed server notifications:', {
          environmentId: this.environmentId,
          code: response.error.code,
          message: response.error.message
        })
        const retryAction = this.session.failMissedRead(action.generation, { retryable: true })
        if (retryAction) {
          this.scheduleMissedReadRetry(retryAction)
        }
        return
      }
      this.invalidateMissedRead()
      const { events, epoch } = parseMissedNotificationsReply(response.result)
      this.session.completeMissedRead(action.generation, events, epoch)
    } catch (error) {
      if (this.stopped || action.generation !== this.activeMissedReadGeneration) {
        return
      }
      if (isRefusedByHost(error)) {
        this.missedReadUnsupported = true
        this.invalidateMissedRead()
        this.session.failMissedRead(action.generation, { retryable: false })
        return
      }
      console.warn('[notifications] Missed server notification catch-up threw:', {
        environmentId: this.environmentId,
        error
      })
      const retryAction = this.session.failMissedRead(action.generation, { retryable: true })
      if (retryAction) {
        this.scheduleMissedReadRetry(retryAction)
      }
    }
  }
}
