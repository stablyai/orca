import {
  deliverForwardedServerNotificationEvent,
  isOriginatedOnRemoteServer,
  parseRemoteNotificationEvent,
  RECONNECT_CATCHUP_MAX_AGE_MS,
  RECONNECT_CATCHUP_MAX_NOTIFICATIONS,
  retireSurvivingSeedDeliveries,
  selectReconnectCatchupEvents,
  type ForwardedServerNotificationTarget,
  type RemoteNotificationWireEvent
} from './forwarded-server-notification-wire'

export {
  parseRemoteNotificationEvent,
  RECONNECT_CATCHUP_MAX_AGE_MS,
  RECONNECT_CATCHUP_MAX_NOTIFICATIONS,
  selectReconnectCatchupEvents,
  type ForwardedServerNotificationTarget,
  type RemoteNotificationWireEvent
}

const MAX_UNRESOLVED_GAP_DEDUP_KEYS = 1024

export type RemoteNotificationMissedReadAction =
  | { mode: 'seed'; epoch: string | undefined; generation: number }
  | { mode: 'catchup'; lastSeenSeq: number; epoch: string | undefined; generation: number }

function advanceCursor(
  currentEpoch: string | undefined,
  currentSeq: number,
  effectiveEpoch: string | undefined,
  events: readonly RemoteNotificationWireEvent[]
): { epoch: string | undefined; seq: number } {
  let epoch = currentEpoch
  let seq = currentSeq
  if (effectiveEpoch && effectiveEpoch !== epoch) {
    epoch = effectiveEpoch
    seq = 0
  }
  for (const event of events) {
    if (
      event.notificationSeq !== undefined &&
      (epoch === undefined ||
        event.notificationEpoch === undefined ||
        event.notificationEpoch === epoch)
    ) {
      seq = Math.max(seq, event.notificationSeq)
    }
  }
  return { epoch, seq }
}

/** Tracks one saved server's notification watermark across initial seed and reconnect catch-up. */
export class RemoteNotificationStreamSession {
  private hasWatermark = false
  private lastSeenEpoch: string | undefined
  private lastSeenSeq = 0
  private lastDeliveredEpoch: string | undefined
  private lastDeliveredSeq = 0
  private generation = 0
  private pendingMode: 'seed' | 'catchup' | null = null
  private pendingReadyEpoch: string | undefined
  private pendingLiveMinSeq: number | undefined
  private pendingLiveMaxEpoch: string | undefined
  private pendingLiveMaxSeq = 0
  private readonly pendingLiveDismissedIds = new Set<string>()
  private readonly deliveredDuringGap = new Set<string>()

  constructor(
    private readonly environmentId: string,
    private readonly target: ForwardedServerNotificationTarget,
    private readonly now: () => number = Date.now
  ) {}

  onReady(readyEpoch: string | undefined): RemoteNotificationMissedReadAction {
    this.generation += 1
    this.pendingReadyEpoch = readyEpoch
    this.pendingLiveMinSeq = undefined
    this.pendingLiveMaxEpoch = undefined
    this.pendingLiveMaxSeq = 0
    this.pendingLiveDismissedIds.clear()
    if (!this.hasWatermark) {
      this.pendingMode = 'seed'
      return { mode: 'seed', epoch: readyEpoch, generation: this.generation }
    }
    this.pendingMode = 'catchup'
    return {
      mode: 'catchup',
      lastSeenSeq: this.lastSeenSeq,
      epoch: this.lastSeenEpoch,
      generation: this.generation
    }
  }

  onLiveEvent(event: RemoteNotificationWireEvent): void {
    // Deliver live events immediately instead of buffering so high-volume bursts never evict
    // alerts and an unresolved catch-up gap stays tracked separately from live progress.
    this.acceptLiveEvent(event)
  }

  completeMissedRead(
    generation: number,
    missed: readonly RemoteNotificationWireEvent[],
    responseEpoch: string | undefined
  ): void {
    if (generation !== this.generation || this.pendingMode === null) {
      return
    }
    const mode = this.pendingMode
    const readyEpoch = this.pendingReadyEpoch
    const minLiveSeq = this.pendingLiveMinSeq
    const liveMaxEpoch = this.pendingLiveMaxEpoch
    const liveMaxSeq = this.pendingLiveMaxSeq
    const liveDismissedIds = new Set(this.pendingLiveDismissedIds)
    this.clearPendingState()

    const effectiveEpoch =
      responseEpoch ?? readyEpoch ?? missed.at(-1)?.notificationEpoch ?? liveMaxEpoch
    // Exclude events that already arrived live after ready so seed never swallows live alerts
    // and reconnect catch-up caps only genuinely missed history.
    const preLiveMissed = missed.filter((event) => {
      if (
        event.notificationEpoch &&
        event.notificationSeq !== undefined &&
        this.deliveredDuringGap.has(`${event.notificationEpoch}:${event.notificationSeq}`)
      ) {
        return false
      }
      return (
        minLiveSeq === undefined ||
        event.notificationSeq === undefined ||
        (effectiveEpoch !== undefined &&
          event.notificationEpoch !== undefined &&
          event.notificationEpoch !== effectiveEpoch) ||
        event.notificationSeq < minLiveSeq
      )
    })
    this.deliveredDuringGap.clear()

    if (mode === 'seed') {
      retireSurvivingSeedDeliveries(this.target, this.environmentId, preLiveMissed)
      // Advance only the history watermark in seed mode, not lastDeliveredSeq, so a post-ready
      // live frame arriving on a separate socket after the seed snapshot is still delivered.
      this.advanceSeenWatermark(effectiveEpoch, preLiveMissed, liveMaxEpoch, liveMaxSeq)
      this.hasWatermark = true
      return
    }

    const sameEpoch = effectiveEpoch !== undefined && effectiveEpoch === this.lastSeenEpoch
    const unseen = sameEpoch
      ? preLiveMissed.filter(
          (event) => event.notificationSeq === undefined || event.notificationSeq > this.lastSeenSeq
        )
      : preLiveMissed
    const now = this.now()
    for (const event of selectReconnectCatchupEvents(unseen, now)) {
      if (
        event.type === 'notification' &&
        event.notificationId !== undefined &&
        liveDismissedIds.has(event.notificationId)
      ) {
        continue
      }
      deliverForwardedServerNotificationEvent(this.target, this.environmentId, event, now)
    }
    this.advanceSeenWatermark(effectiveEpoch, unseen, liveMaxEpoch, liveMaxSeq)
    const nextDelivered = advanceCursor(
      this.lastDeliveredEpoch,
      this.lastDeliveredSeq,
      effectiveEpoch,
      unseen
    )
    this.lastDeliveredEpoch = nextDelivered.epoch
    this.lastDeliveredSeq = nextDelivered.seq
    this.hasWatermark = true
  }

  failMissedRead(
    generation: number,
    options?: { retryable?: boolean }
  ): RemoteNotificationMissedReadAction | null {
    if (generation !== this.generation || this.pendingMode === null) {
      return null
    }
    if (options?.retryable) {
      return this.pendingMode === 'seed'
        ? { mode: 'seed', epoch: this.pendingReadyEpoch, generation }
        : {
            mode: 'catchup',
            lastSeenSeq: this.lastSeenSeq,
            epoch: this.lastSeenEpoch,
            generation
          }
    }
    const liveMaxEpoch = this.pendingLiveMaxEpoch
    const liveMaxSeq = this.pendingLiveMaxSeq
    this.clearPendingState()
    this.deliveredDuringGap.clear()
    if (liveMaxEpoch !== undefined) {
      this.advanceSeenWatermark(liveMaxEpoch, [], liveMaxEpoch, liveMaxSeq)
      this.hasWatermark = true
    }
    return null
  }

  onDisconnected(): void {
    // If live events already arrived during initial seed before disconnect, commit their watermark
    // so reconnecting does not re-seed and suppress them or miss subsequent offline events.
    if (this.pendingMode === 'seed' && this.pendingLiveMaxEpoch !== undefined) {
      this.advanceSeenWatermark(
        this.pendingLiveMaxEpoch,
        [],
        this.pendingLiveMaxEpoch,
        this.pendingLiveMaxSeq
      )
      this.hasWatermark = true
    }
    // Invalidate an in-flight seed/catchup so its stale reply cannot flush after disconnect.
    this.generation += 1
    this.clearPendingState()
  }

  private clearPendingState(): void {
    this.pendingMode = null
    this.pendingReadyEpoch = undefined
    this.pendingLiveMinSeq = undefined
    this.pendingLiveMaxEpoch = undefined
    this.pendingLiveMaxSeq = 0
    this.pendingLiveDismissedIds.clear()
  }

  private acceptLiveEvent(event: RemoteNotificationWireEvent): void {
    if (event.notificationSeq !== undefined && event.notificationEpoch) {
      if (
        event.notificationEpoch === this.lastDeliveredEpoch &&
        event.notificationSeq <= this.lastDeliveredSeq
      ) {
        return
      }
      if (event.notificationEpoch !== this.lastDeliveredEpoch) {
        this.lastDeliveredEpoch = event.notificationEpoch
        this.lastDeliveredSeq = event.notificationSeq
      } else {
        this.lastDeliveredSeq = Math.max(this.lastDeliveredSeq, event.notificationSeq)
      }
    }
    if (this.pendingMode !== null) {
      if (event.type === 'dismiss' && isOriginatedOnRemoteServer(event)) {
        this.pendingLiveDismissedIds.add(event.notificationId)
      }
      if (event.notificationSeq !== undefined) {
        if (
          this.pendingReadyEpoch === undefined ||
          event.notificationEpoch === undefined ||
          event.notificationEpoch === this.pendingReadyEpoch
        ) {
          this.pendingLiveMinSeq =
            this.pendingLiveMinSeq === undefined
              ? event.notificationSeq
              : Math.min(this.pendingLiveMinSeq, event.notificationSeq)
        }
        if (event.notificationEpoch) {
          if (event.notificationEpoch !== this.pendingLiveMaxEpoch) {
            this.pendingLiveMaxEpoch = event.notificationEpoch
            this.pendingLiveMaxSeq = event.notificationSeq
          } else {
            this.pendingLiveMaxSeq = Math.max(this.pendingLiveMaxSeq, event.notificationSeq)
          }
          if (
            this.pendingMode === 'catchup' &&
            this.deliveredDuringGap.size < MAX_UNRESOLVED_GAP_DEDUP_KEYS
          ) {
            this.deliveredDuringGap.add(`${event.notificationEpoch}:${event.notificationSeq}`)
          }
        }
      }
    } else if (event.notificationSeq !== undefined && event.notificationEpoch) {
      if (event.notificationEpoch !== this.lastSeenEpoch) {
        this.lastSeenEpoch = event.notificationEpoch
        this.lastSeenSeq = event.notificationSeq
      } else {
        this.lastSeenSeq = Math.max(this.lastSeenSeq, event.notificationSeq)
      }
      this.hasWatermark = true
    }
    deliverForwardedServerNotificationEvent(this.target, this.environmentId, event, this.now())
  }

  private advanceSeenWatermark(
    effectiveEpoch: string | undefined,
    events: readonly RemoteNotificationWireEvent[],
    liveMaxEpoch: string | undefined,
    liveMaxSeq: number
  ): void {
    const next = advanceCursor(this.lastSeenEpoch, this.lastSeenSeq, effectiveEpoch, events)
    this.lastSeenEpoch = next.epoch
    this.lastSeenSeq = next.seq
    if (liveMaxEpoch !== undefined) {
      if (liveMaxEpoch !== this.lastSeenEpoch) {
        this.lastSeenEpoch = liveMaxEpoch
        this.lastSeenSeq = liveMaxSeq
      } else {
        this.lastSeenSeq = Math.max(this.lastSeenSeq, liveMaxSeq)
      }
    }
  }
}
