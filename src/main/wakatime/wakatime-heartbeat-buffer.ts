import type {
  WakaTimeActivityEvent,
  WakaTimeCliCallRecord,
  WakaTimePipelineEvent,
  WakaTimePipelineStage
} from '../../shared/wakatime/wakatime-types'

const MAX_PIPELINE_EVENTS = 50
const MAX_CLI_CALLS = 10
const MAX_QUEUE_SIZE = 200

export class WakaTimeHeartbeatBuffer {
  private readonly queue: WakaTimeActivityEvent[] = []
  private readonly recentEvents: WakaTimePipelineEvent[] = []
  private readonly recentCliCalls: WakaTimeCliCallRecord[] = []
  private lastEnqueuedEntity = ''
  private lastEnqueuedCategory = ''
  private lastEnqueuedAt = 0
  private nextEventId = 1
  private nextCliCallId = 1

  public get queuedCount(): number {
    return this.queue.length
  }

  public tryEnqueue(event: WakaTimeActivityEvent, nowMs: number, minIntervalMs: number): boolean {
    const changed =
      event.entity !== this.lastEnqueuedEntity ||
      event.category !== this.lastEnqueuedCategory ||
      nowMs - this.lastEnqueuedAt >= minIntervalMs
    if (!event.isWrite && !changed) {
      return false
    }
    this.lastEnqueuedEntity = event.entity
    this.lastEnqueuedCategory = event.category
    this.lastEnqueuedAt = nowMs
    if (this.queue.length >= MAX_QUEUE_SIZE) {
      this.queue.shift()
    }
    this.queue.push(event)
    return true
  }

  public drain(): WakaTimeActivityEvent[] {
    return this.queue.splice(0)
  }

  public requeueFront(events: readonly WakaTimeActivityEvent[]): void {
    if (events.length === 0) {
      return
    }
    const merged = [...events, ...this.queue]
    const excess = merged.length - MAX_QUEUE_SIZE
    this.queue.splice(0, this.queue.length, ...(excess > 0 ? merged.slice(excess) : merged))
  }

  public recordEvent(
    stage: WakaTimePipelineStage,
    source: WakaTimeActivityEvent['source'] | 'system',
    entity: string,
    debugLogging: boolean,
    category?: WakaTimeActivityEvent['category'],
    detail?: string
  ): void {
    this.recentEvents.unshift({
      id: this.nextEventId++,
      timestamp: Date.now(),
      stage,
      source,
      entity,
      category,
      detail
    })
    if (this.recentEvents.length > MAX_PIPELINE_EVENTS) {
      this.recentEvents.length = MAX_PIPELINE_EVENTS
    }
    if (debugLogging) {
      console.log(`[wakatime] ${stage} (${source}) ${entity}${detail ? ` - ${detail}` : ''}`)
    }
  }

  public recordCliCall(call: Omit<WakaTimeCliCallRecord, 'id' | 'timestamp'>): void {
    this.recentCliCalls.unshift({ ...call, id: this.nextCliCallId++, timestamp: Date.now() })
    if (this.recentCliCalls.length > MAX_CLI_CALLS) {
      this.recentCliCalls.length = MAX_CLI_CALLS
    }
  }

  public getRecentEvents(): WakaTimePipelineEvent[] {
    return [...this.recentEvents]
  }

  public getRecentCliCalls(): WakaTimeCliCallRecord[] {
    return [...this.recentCliCalls]
  }
}

/** Schedules flushes without ever postponing an earlier pending deadline. */
export class WakaTimeFlushTimer {
  private timer: ReturnType<typeof setTimeout> | null = null
  private deadlineAt: number | null = null

  public schedule(delayMs: number, onFire: () => void): void {
    const nextDeadline = Date.now() + delayMs
    if (this.timer && this.deadlineAt !== null && this.deadlineAt <= nextDeadline) {
      return
    }
    this.clear()
    this.deadlineAt = nextDeadline
    this.timer = setTimeout(() => {
      this.timer = null
      this.deadlineAt = null
      onFire()
    }, delayMs)
  }

  public clear(): void {
    clearTimeout(this.timer ?? undefined)
    this.timer = null
    this.deadlineAt = null
  }
}
