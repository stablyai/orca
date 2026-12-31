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

type SeqRange = { start: number; end: number }
type LiveWatermark = { epoch: string | undefined; seq: number | undefined }

function isEventSupersededByLive(
  event: RemoteNotificationWireEvent,
  supersededById: ReadonlyMap<string, LiveWatermark>,
  effectiveEpoch: string | undefined
): boolean {
  if (event.notificationId === undefined) {
    return false
  }
  const live = supersededById.get(event.notificationId)
  if (!live) {
    return false
  }
  // A live watermark from an older epoch never supersedes events from the current epoch.
  if (effectiveEpoch && live.epoch && live.epoch !== effectiveEpoch) {
    return false
  }
  if (event.notificationEpoch && live.epoch && event.notificationEpoch !== live.epoch) {
    return true
  }
  if (event.notificationSeq === undefined || live.seq === undefined) {
    return true
  }
  return event.notificationSeq < live.seq
}

export type RemoteNotificationMissedReadAction =
  | { mode: 'seed'; epoch: string | undefined; generation: number }
  | { mode: 'catchup'; lastSeenSeq: number; epoch: string | undefined; generation: number }

function addSeqToRanges(rangesByEpoch: Map<string, SeqRange[]>, epoch: string, seq: number): void {
  const ranges = rangesByEpoch.get(epoch)
  if (!ranges) {
    rangesByEpoch.set(epoch, [{ start: seq, end: seq }])
    return
  }
  ranges.push({ start: seq, end: seq })
  ranges.sort((a, b) => a.start - b.start)
  let write = 0
  for (let read = 1; read < ranges.length; read += 1) {
    const prev = ranges[write]!
    const next = ranges[read]!
    if (next.start <= prev.end + 1) {
      prev.end = Math.max(prev.end, next.end)
    } else {
      write += 1
      ranges[write] = next
    }
  }
  ranges.length = write + 1
}

function rangesContainSeq(
  rangesByEpoch: ReadonlyMap<string, readonly SeqRange[]>,
  epoch: string,
  seq: number
): boolean {
  const ranges = rangesByEpoch.get(epoch)
  if (!ranges) {
    return false
  }
  for (const range of ranges) {
    if (seq < range.start) {
      return false
    }
    if (seq <= range.end) {
      return true
    }
  }
  return false
}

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
  /** Latest live watermark per originated notification ID while recovery is pending. */
  private readonly liveSupersededById = new Map<string, LiveWatermark>()
  /** Exact seq intervals delivered live during an unresolved catch-up gap, merged per epoch. */
  private readonly deliveredDuringGapRanges = new Map<string, SeqRange[]>()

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
    if (readyEpoch) {
      for (const [id, watermark] of this.liveSupersededById) {
        if (watermark.epoch && watermark.epoch !== readyEpoch) {
          this.liveSupersededById.delete(id)
        }
      }
      for (const epoch of this.deliveredDuringGapRanges.keys()) {
        if (epoch !== readyEpoch) {
          this.deliveredDuringGapRanges.delete(epoch)
        }
      }
    }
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
    const supersededById = new Map(this.liveSupersededById)
    this.clearPendingState()
    this.liveSupersededById.clear()

    const effectiveEpoch =
      responseEpoch ?? readyEpoch ?? missed.at(-1)?.notificationEpoch ?? liveMaxEpoch
    // Exclude events already delivered live during this or an interrupted catch-up attempt.
    const preLiveMissed = missed.filter((event) => {
      if (
        event.notificationEpoch &&
        event.notificationSeq !== undefined &&
        rangesContainSeq(
          this.deliveredDuringGapRanges,
          event.notificationEpoch,
          event.notificationSeq
        )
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
    this.deliveredDuringGapRanges.clear()

    if (mode === 'seed') {
      retireSurvivingSeedDeliveries(this.target, this.environmentId, preLiveMissed, (event) =>
        isEventSupersededByLive(event, supersededById, effectiveEpoch)
      )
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
      if (isEventSupersededByLive(event, supersededById, effectiveEpoch)) {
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
    this.liveSupersededById.clear()
    this.deliveredDuringGapRanges.clear()
    if (liveMaxEpoch !== undefined) {
      this.advanceSeenWatermark(liveMaxEpoch, [], liveMaxEpoch, liveMaxSeq)
      this.hasWatermark = true
    }
    return null
  }

  onDisconnected(): void {
    // If live events arrived during initial seed before disconnect, commit their watermark so
    // reconnecting switches to catch-up instead of re-seeding over them.
    if (this.pendingMode === 'seed') {
      if (this.pendingLiveMaxEpoch !== undefined) {
        this.advanceSeenWatermark(
          this.pendingLiveMaxEpoch,
          [],
          this.pendingLiveMaxEpoch,
          this.pendingLiveMaxSeq
        )
        this.hasWatermark = true
      }
      this.liveSupersededById.clear()
      this.deliveredDuringGapRanges.clear()
    }
    // Preserve liveSupersededById and deliveredDuringGapRanges across an interrupted catch-up
    // until a subsequent reconnect resolves the gap.
    this.generation += 1
    this.clearPendingState()
  }

  private clearPendingState(): void {
    this.pendingMode = null
    this.pendingReadyEpoch = undefined
    this.pendingLiveMinSeq = undefined
    this.pendingLiveMaxEpoch = undefined
    this.pendingLiveMaxSeq = 0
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
      if (event.notificationId !== undefined && isOriginatedOnRemoteServer(event)) {
        const previous = this.liveSupersededById.get(event.notificationId)
        if (
          !previous ||
          previous.seq === undefined ||
          event.notificationSeq === undefined ||
          (event.notificationEpoch &&
            previous.epoch &&
            event.notificationEpoch !== previous.epoch) ||
          event.notificationSeq >= previous.seq
        ) {
          this.liveSupersededById.set(event.notificationId, {
            epoch: event.notificationEpoch,
            seq: event.notificationSeq
          })
        }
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
          if (this.pendingMode === 'catchup') {
            addSeqToRanges(
              this.deliveredDuringGapRanges,
              event.notificationEpoch,
              event.notificationSeq
            )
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
