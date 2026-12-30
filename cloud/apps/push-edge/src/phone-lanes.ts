import type { PushProviderOutcome } from '../../push/src/providers/push-provider-outcome'
import type { QueuedAlert, Receipt, ShardChange, ShardState } from './shard-state'

// A lane this quiet has died with the request it ran in. Longer than two provider timeouts plus a
// token refresh, so a slow send is not repeated.
export const LANE_STALLED_MS = 45_000
export const LATE_MS = 10_000

export type SendResult = (PushProviderOutcome | { status: 'covered' }) & { receipt?: Receipt }
export type LaneCounter =
  | 'sent'
  | 'covered'
  | 'dead'
  | 'error'
  | 'retry'
  | 'late'
  | 'expired'
  | 'dismissed'
  | 'stalled'
  // Sent without its text, or for a dismissal not at all: a restart took what it needs.
  | 'general'
  | 'dismissal_lost'

type Lane = {
  turn: number
  activeAt: number
  // When its last send ended, and so when it could take the next alert.
  freeAt: number
  sending: string | null
  wake: (() => void) | null
}

type PhoneLanesOptions = {
  state: ShardState
  record: (change: ShardChange) => void
  // Resolves once this alert is durable. Its phone's last result may still be unsaved: waiting for that
  // would space a phone's alerts a commit apart, and losing it only repeats an alert.
  saved: (id: string) => Promise<void>
  send: (alert: QueuedAlert) => Promise<SendResult>
  // Keeps the shard alive, and the lane's work tied to the event that started it.
  hold: (work: Promise<void>) => void
  count: (counter: LaneCounter) => void
  now?: () => number
}

// Sends each phone's alerts one at a time. A lane runs inside the event (request or alarm) that
// started it, because outbound work dies with its event; any later event restarts a stalled lane.
export class PhoneLanes {
  private readonly lanes = new Map<string, Lane>()
  private readonly now: () => number

  constructor(private readonly options: PhoneLanesOptions) {
    this.now = options.now ?? Date.now
  }

  isSending(id: string, registrationId: string): boolean {
    return this.lanes.get(registrationId)?.sending === id
  }

  get active(): number {
    return this.lanes.size
  }

  // Call from an event, after the alerts to send are durable.
  start(registrationIds: Iterable<string>): void {
    for (const registrationId of registrationIds) {
      const lane = this.lanes.get(registrationId)
      if (lane && this.now() - lane.activeAt <= LANE_STALLED_MS) {
        lane.wake?.()
      } else {
        this.startOne(registrationId)
      }
    }
  }

  startAll(): void {
    this.start(this.options.state.phonesWaiting())
  }

  private startOne(registrationId: string): void {
    const lane = this.lanes.get(registrationId)
    if (!lane) {
      const started: Lane = {
        turn: 1,
        activeAt: this.now(),
        freeAt: 0,
        sending: null,
        wake: null
      }
      this.lanes.set(registrationId, started)
      this.options.hold(this.run(registrationId, started))
    } else {
      this.options.count('stalled')
      lane.turn++
      lane.activeAt = this.now()
      this.options.hold(this.run(registrationId, lane))
    }
  }

  private async run(registrationId: string, lane: Lane): Promise<void> {
    const { state, record, count } = this.options
    const { turn } = lane
    for (;;) {
      const alert = state.nextFor(registrationId)
      if (!alert) {
        this.lanes.delete(registrationId)
        return
      }
      const now = this.now()
      lane.activeAt = now
      const over =
        alert.expiresAt <= now
          ? 'expired'
          : state.isDismissed(alert)
            ? 'dismissed'
            : // The phone finds what to remove by an ID that is never saved.
              alert.general && alert.notification.kind === 'dismiss'
              ? 'dismissal_lost'
              : null
      if (over) {
        count(over)
        record({ t: 'done', id: alert.id })
        continue
      }
      await (alert.dueAt > now
        ? this.pause(lane, Math.min(alert.dueAt - now, LANE_STALLED_MS / 2))
        : this.sendOne(alert, lane))
      if (lane.turn !== turn) {
        return
      }
    }
  }

  private async sendOne(alert: QueuedAlert, lane: Lane): Promise<void> {
    const { record, count, send, saved } = this.options
    const { turn } = lane
    lane.sending = alert.id
    await saved(alert.id)
    if (lane.turn !== turn) {
      return
    }
    // As the gateway counts it: a phone's own queue is not lateness, or one busy host raises the alarm.
    if (alert.attempts === 0 && this.now() - Math.max(alert.dueAt, lane.freeAt) > LATE_MS) {
      count('late')
    }
    const attempts = alert.attempts + 1
    const result: SendResult = await send(alert).catch(() => ({
      status: 'error',
      reason: 'failed',
      retryable: true,
      retryAfterMs: 5000
    }))
    if (lane.turn !== turn) {
      return
    }
    lane.sending = null
    lane.freeAt = this.now()
    count(result.status)
    if (result.status === 'sent' && alert.general) {
      count('general')
    }
    if (result.status === 'error' && result.retryable) {
      const backoff = Math.min(30_000, 1000 * 2 ** Math.min(attempts, 5))
      const dueAt = this.now() + Math.max(result.retryAfterMs ?? 0, backoff)
      if (dueAt < alert.expiresAt) {
        count('retry')
        record({ t: 'retry', id: alert.id, dueAt, attempts })
        return
      }
    }
    record({ t: 'done', id: alert.id, ...(result.receipt && { receipt: result.receipt }) })
  }

  private async pause(lane: Lane, ms: number): Promise<void> {
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, ms)
      lane.wake = () => {
        clearTimeout(timer)
        resolve()
      }
    })
    lane.wake = null
  }
}
