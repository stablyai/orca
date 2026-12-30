// The wake channel a hello answer offers: a socket that says when to poll, so polls need not be held.
// Without an open socket (past a short grace) the client long-polls exactly as without an offer.
import {
  CONNECTOR_WAKE_KEEPALIVE_INTERVAL_MS,
  CONNECTOR_WAKE_MAX_HOLD_MS,
  type ConnectorWakeOffer
} from '../../../../cloud/packages/connector-contract/src/wake-messages'
import { RetryAfterFloor } from '../../network/retry-after-floor'
import { isBackgroundRefreshSuspended, onSystemResume } from '../../power/system-power-lifecycle'
import type { ConnectorWakeTokenResult } from '../connector-transport'
import {
  openConnectorWakeSocket,
  type ConnectorWakeSocketEnd,
  type ConnectorWakeSocketFactory
} from './connector-wake-socket'

// A dropped socket gets this long to come back before the client long-polls again.
const DOWN_GRACE_MS = 10_000
// Failed connects in a row after which the client long-polls while it keeps redialing.
const MAX_FAILED_CONNECTS = 3
const BACKOFF_BASE_MS = 1_000
const BACKOFF_MAX_MS = 60_000
const MAX_RETRY_AFTER_MS = 5 * 60_000
// A wake's poll holds briefly; every other poll here (safety, follow-up, catch-up) returns at once.
const WAKE_POLL_HOLD_MS = Math.min(2_000, CONNECTOR_WAKE_MAX_HOLD_MS)

export type ConnectorWakePoll = { holdMs: number }

/** Where to dial; a channel that is never polled (the invite wake) has no safety poll. */
export type ConnectorWakeChannelOffer = Pick<ConnectorWakeOffer, 'wakeUrl'> &
  Partial<Pick<ConnectorWakeOffer, 'safetyPollMs'>>

/** What a socket did, for an owner that reacts to it rather than polling through `nextPoll`. */
export type ConnectorWakeEvents = {
  opened?(): void
  wake?(): void
  ended?(end: ConnectorWakeSocketEnd): void
  sharesChanged?(): void
}

export type ConnectorWakeChannelDeps = {
  /** The wake token, renewed first when `renew` (a 401) or when it has under a minute left. */
  token: (renew: boolean) => Promise<ConnectorWakeTokenResult>
  random: () => number
  socketFactory?: ConnectorWakeSocketFactory
  events?: ConnectorWakeEvents
}

export class ConnectorWakeChannel {
  private offered: ConnectorWakeChannelOffer | null = null
  // Refused until the next hello (country refused, replaced, frame too big, no wake token).
  private refused = false
  private stopped = false
  private socket: { close(): void } | null = null
  private dialing = false
  private open = false
  private openedAt = 0
  private downSince: number | null = null
  private closedAt: number | null = null
  private failures = 0
  private attempt = 0
  private readonly retryFloor = new RetryAfterFloor()
  private redial: ReturnType<typeof setTimeout> | null = null
  // The next poll owed, by why: a wake holds briefly, anything else not at all.
  private owed: 'wake' | 'other' | null = null
  private safetyDueAt = 0
  private changed: (() => void) | null = null
  private unsubscribeResume: (() => void) | null = null

  constructor(private readonly deps: ConnectorWakeChannelDeps) {
    this.unsubscribeResume = onSystemResume(() => this.resume())
  }

  /** Each hello answer: its offer, or null when it offers none. */
  offer(offer: ConnectorWakeChannelOffer | null): void {
    if (this.stopped) {
      return
    }
    if (!offer || offer.wakeUrl !== this.offered?.wakeUrl) {
      this.retryFloor.clear()
      this.drop()
    }
    this.offered = offer
    this.refused = false
    this.failures = 0
    if (offer) {
      this.safetyDueAt ||= this.safetyDue()
      this.dial(false)
    }
    this.notify()
  }

  /** Work the cloud may now hand out without a wake (an accepted ack); coalesced with others. */
  requestPoll(): void {
    this.owed ??= 'other'
    this.notify()
  }

  /** A poll went out: it covers whatever was owed, and the safety poll restarts from now. */
  polled(): void {
    this.owed = null
    this.safetyDueAt = this.safetyDue()
  }

  /** Whether a socket is open now. */
  get connected(): boolean {
    return this.open
  }

  /** Whether the client polls without holding now: an open socket, or one still in its grace. */
  get active(): boolean {
    if (!this.offered || this.refused || this.stopped) {
      return false
    }
    if (this.open) {
      return true
    }
    return (
      this.downSince !== null &&
      Date.now() - this.downSince <= DOWN_GRACE_MS &&
      this.failures < MAX_FAILED_CONNECTS
    )
  }

  /** The next poll's hold, once one is owed; null once the client should long-poll instead, or
   *  once `stale` (its hello was replaced or dropped; `recheck` says so). */
  async nextPoll(signal: AbortSignal, stale: () => boolean): Promise<ConnectorWakePoll | null> {
    while (!signal.aborted && this.active && !stale()) {
      const now = Date.now()
      if (this.open && this.owed) {
        const holdMs = this.owed === 'wake' ? WAKE_POLL_HOLD_MS : 0
        this.owed = null
        return { holdMs }
      }
      if (this.open && now >= this.safetyDueAt) {
        return { holdMs: 0 }
      }
      const until = this.open ? this.safetyDueAt : (this.downSince ?? now) + DOWN_GRACE_MS + 1
      await this.waitForChange(Math.max(1, until - now), signal)
    }
    return null
  }

  /** Something `nextPoll`'s `stale` reads changed. */
  recheck(): void {
    this.notify()
  }

  /** System woke: cut local sleep backoff while respecting any server Retry-After floor. */
  resume(): void {
    if (this.stopped || !this.offered || this.refused) {
      return
    }
    this.failures = 0
    this.attempt = 0
    clearTimeout(this.redial ?? undefined)
    this.redial = null
    if (!this.open && !this.socket && !this.dialing) {
      const waitMs = this.retryFloor.remainingMs()
      void (waitMs > 0 ? this.scheduleRedial(waitMs) : this.dial(false))
    }
    this.owed ??= 'other'
    this.notify()
  }

  private scheduleRedial(delayMs: number): void {
    this.redial = setTimeout(() => ((this.redial = null), this.dial(false)), delayMs)
    this.redial.unref?.()
  }

  stop(): void {
    this.stopped = true
    this.unsubscribeResume?.()
    this.unsubscribeResume = null
    this.offered = null
    this.drop()
    this.notify()
  }

  private safetyDue(): number {
    const base = this.offered?.safetyPollMs ?? 0
    // ± a sixth: 3 min ± 30 s at the default.
    return Date.now() + base + ((this.deps.random() * 2 - 1) * base) / 6
  }

  private drop(): void {
    clearTimeout(this.redial ?? undefined)
    this.redial = null
    if (this.open) {
      this.closedAt = Date.now()
    }
    this.socket?.close()
    this.socket = null
    this.open = false
    this.downSince = null
  }

  private dial(renewed: boolean): void {
    const offer = this.offered
    if (
      !offer ||
      this.refused ||
      this.stopped ||
      this.socket ||
      this.dialing ||
      this.redial ||
      isBackgroundRefreshSuspended()
    ) {
      return
    }
    this.dialing = true
    void this.deps
      .token(renewed)
      .catch((): 'failed' => 'failed')
      .then((token) => {
        this.dialing = false
        if (this.refused || this.stopped || this.socket) {
          return
        }
        // A newer hello's offer came while this token was fetched: dial for that one instead.
        if (this.offered !== offer) {
          this.dial(renewed)
          return
        }
        // An auth service without wake tokens: long-poll until the next hello.
        if (token === 'none') {
          this.refused = true
          this.notify()
          return
        }
        // A mint that failed (network, auth 5xx) is a failed connect: back off and dial again.
        if (token === 'failed') {
          this.ended({ opened: false, action: 'backoff', retryAfterMs: null, code: null }, renewed)
          return
        }
        const gapMs = this.closedAt === null ? null : Date.now() - this.closedAt
        this.socket = this.connect(offer, token.token, gapMs, renewed)
      })
  }

  private connect(
    offer: ConnectorWakeChannelOffer,
    token: string,
    gapMs: number | null,
    renewed: boolean
  ): { close(): void } | null {
    try {
      const socket = openConnectorWakeSocket(
        offer.wakeUrl,
        token,
        gapMs,
        {
          opened: () => this.opened(),
          wake: () => {
            this.owed = 'wake'
            this.notify()
            this.deps.events?.wake?.()
          },
          sharesChanged: () => this.deps.events?.sharesChanged?.(),
          ended: (end) => {
            if (this.socket === socket) {
              this.ended(end, renewed)
            }
          }
        },
        this.deps.socketFactory,
        this.deps.random
      )
      return socket
    } catch (error) {
      // An address this build can't dial: long-poll until the next hello.
      console.warn('[connector] wake socket could not open', error)
      this.refused = true
      this.notify()
      return null
    }
  }

  private opened(): void {
    this.open = true
    this.openedAt = Date.now()
    this.downSince = null
    this.failures = 0
    this.retryFloor.clear()
    // Wakes sent while it was down or connecting are lost: one poll catches up.
    this.owed ??= 'other'
    this.notify()
    this.deps.events?.opened?.()
  }

  private ended(end: ConnectorWakeSocketEnd, renewed: boolean): void {
    const now = Date.now()
    this.socket = null
    if (this.open) {
      this.open = false
      this.closedAt = now
      this.downSince = now
    }
    this.deps.events?.ended?.(end)
    if (end.action === 'until-hello') {
      this.refused = true
      this.notify()
      return
    }
    if (end.retryAfterMs !== null) {
      this.retryFloor.extend(Math.min(end.retryAfterMs, MAX_RETRY_AFTER_MS))
    }
    if (isBackgroundRefreshSuspended()) {
      this.notify()
      return
    }
    if (end.action === 'refresh-token' && !renewed) {
      this.dial(true)
      this.notify()
      return
    }
    if (!end.opened) {
      this.failures++
    }
    // Only a socket that outlived its first keepalive resets the backoff, so a bad link can't loop tightly.
    if (end.opened && now - this.openedAt >= 2 * CONNECTOR_WAKE_KEEPALIVE_INTERVAL_MS) {
      this.attempt = 0
    }
    const cap = Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * 2 ** this.attempt++)
    const delayMs =
      end.retryAfterMs === null
        ? this.deps.random() * cap
        : Math.min(end.retryAfterMs, MAX_RETRY_AFTER_MS)
    this.scheduleRedial(Math.max(delayMs, this.retryFloor.remainingMs()))
    this.notify()
  }

  private waitForChange(ms: number, signal: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      const done = (): void => {
        clearTimeout(timer)
        signal.removeEventListener('abort', done)
        if (this.changed === done) {
          this.changed = null
        }
        resolve()
      }
      const timer = setTimeout(done, ms)
      signal.addEventListener('abort', done, { once: true })
      this.changed = done
    })
  }

  private notify(): void {
    this.changed?.()
  }
}
