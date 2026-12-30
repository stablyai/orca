const COUNTER_NAMES = [
  'ip_rate_limited',
  'request_error',
  'challenge_issued',
  'challenge_rejected',
  'session_issued',
  'session_rejected',
  'session_edge',
  'edge_unavailable',
  'device_registered',
  'device_rejected',
  'device_deleted',
  'send_queued',
  'send_dead',
  'send_rate_limited',
  'send_error',
  'send_busy',
  'delivery_sent',
  'delivery_dead',
  'delivery_error',
  'delivery_retry',
  'delivery_late',
  // The edge's share of the counters above, so that a fault there shows while its share is small.
  'edge_queued',
  'edge_sent',
  'edge_late',
  // Sends the edge gave back because a shard was down or full.
  'edge_refused'
] as const

type PushCounterName = (typeof COUNTER_NAMES)[number]

// Aggregate counters only. Nothing here may accept a token, a title, a body,
// or more than the first four characters of a host fingerprint.
export class PushObservability {
  private counters = new Map<PushCounterName, number>()
  private timer: NodeJS.Timeout | null = null

  record(name: PushCounterName, delta = 1): void {
    this.counters.set(name, (this.counters.get(name) ?? 0) + delta)
  }

  recordEdge(counters: Record<string, number>): void {
    for (const name of COUNTER_NAMES) {
      this.record(name, counters[name] ?? 0)
    }
    this.record('edge_queued', counters.send_queued ?? 0)
    this.record('edge_sent', counters.delivery_sent ?? 0)
    this.record('edge_late', counters.delivery_late ?? 0)
  }

  consume(): Record<PushCounterName, number> {
    const snapshot = Object.fromEntries(
      COUNTER_NAMES.map((name) => [name, this.counters.get(name) ?? 0])
    ) as Record<PushCounterName, number>
    this.counters = new Map()
    return snapshot
  }

  start(intervalMs = 60_000): void {
    if (this.timer) {
      return
    }
    this.timer = setInterval(() => {
      const counters = this.consume()
      if (Object.values(counters).every((value) => value === 0)) {
        return
      }
      console.warn(JSON.stringify({ event: 'orca_push_counters', ...counters }))
    }, intervalMs)
    this.timer.unref()
  }

  stop(): void {
    if (!this.timer) {
      return
    }
    clearInterval(this.timer)
    this.timer = null
  }
}
