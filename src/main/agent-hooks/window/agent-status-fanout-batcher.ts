export const AGENT_STATUS_SET_CHANNEL = 'agentStatus:set'
export const AGENT_STATUS_SET_BATCH_CHANNEL = 'agentStatus:setBatch'
export const DEFAULT_AGENT_STATUS_FANOUT_FLUSH_MS = 16
export const DEFAULT_AGENT_STATUS_FANOUT_MAX_BATCH = 256

export type AgentStatusFanoutTarget = {
  isDestroyed: () => boolean
  send: (channel: string, payload: unknown) => void
}

export type AgentStatusFanoutBatcherOptions = {
  flushIntervalMs?: number
  maxBatchSize?: number
}

/**
 * Orders per-window `agentStatus:set` payloads into one IPC message per flush tick
 * without collapsing or dropping distinct status transitions.
 */
export class AgentStatusFanoutBatcher {
  private readonly flushIntervalMs: number
  private readonly maxBatchSize: number
  private readonly pendingByTarget = new Map<AgentStatusFanoutTarget, Record<string, unknown>[]>()
  private pendingCount = 0
  private flushTimer: ReturnType<typeof setTimeout> | null = null
  private disposed = false

  constructor(options: AgentStatusFanoutBatcherOptions = {}) {
    this.flushIntervalMs = options.flushIntervalMs ?? DEFAULT_AGENT_STATUS_FANOUT_FLUSH_MS
    this.maxBatchSize = options.maxBatchSize ?? DEFAULT_AGENT_STATUS_FANOUT_MAX_BATCH
  }

  get queuedEventCount(): number {
    return this.pendingCount
  }

  get hasScheduledFlush(): boolean {
    return this.flushTimer !== null
  }

  enqueue(target: AgentStatusFanoutTarget, payload: Record<string, unknown>): void {
    if (this.disposed || target.isDestroyed()) {
      return
    }
    let queue = this.pendingByTarget.get(target)
    if (!queue) {
      queue = []
      this.pendingByTarget.set(target, queue)
    }
    queue.push(payload)
    this.pendingCount += 1
    if (this.pendingCount >= this.maxBatchSize) {
      this.flush()
      return
    }
    if (this.flushTimer === null) {
      this.flushTimer = setTimeout(() => {
        this.flushTimer = null
        this.flush()
      }, this.flushIntervalMs)
      this.flushTimer.unref?.()
    }
  }

  flush(): number {
    if (this.flushTimer !== null) {
      clearTimeout(this.flushTimer)
      this.flushTimer = null
    }
    if (this.pendingByTarget.size === 0) {
      return 0
    }
    // Snapshot and clear before sending so re-entrant enqueues land in the next tick.
    const pendingEntries = [...this.pendingByTarget]
    this.pendingByTarget.clear()
    this.pendingCount = 0
    let sendCount = 0
    for (const [target, events] of pendingEntries) {
      if (target.isDestroyed()) {
        continue
      }
      try {
        if (events.length === 1) {
          target.send(AGENT_STATUS_SET_CHANNEL, events[0])
        } else {
          target.send(AGENT_STATUS_SET_BATCH_CHANNEL, events)
        }
        sendCount += 1
      } catch {
        // Ignore disposed renderers during teardown.
      }
    }
    return sendCount
  }

  dispose(): void {
    // Mark disposed before flushing so re-entrant enqueues during teardown cannot re-arm a timer.
    this.disposed = true
    this.flush()
  }

  reset(): void {
    this.flush()
    this.disposed = false
  }
}

export function createAgentStatusFanoutBatcher(
  options?: AgentStatusFanoutBatcherOptions
): AgentStatusFanoutBatcher {
  return new AgentStatusFanoutBatcher(options)
}

// Process-wide window fanout; lives here so quit can dispose it without loading window routing.
export const mainWindowAgentStatusFanout = createAgentStatusFanoutBatcher()
