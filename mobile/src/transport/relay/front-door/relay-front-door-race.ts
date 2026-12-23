import type {
  RelayClientSocket,
  RelayClientSocketEvents
} from '../../../../../src/shared/remote-runtime/relay/client/relay-client-platform'
import { isBusyRelayHello } from './relay-busy-hello'
import type { RelayFrontDoorMemory } from './relay-front-door-memory'
import { otherRelayFrontDoorUrl, relayFrontDoorHost } from './relay-front-doors'

// A healthy open is DNS, TCP, TLS and one edge round trip; past this the second front door is dialed too.
export const FRONT_DOOR_STAGGER_MS = 2_000
// The edge answers within its 10 s attach deadline even when the computer does not.
const SILENT_OPEN_MS = 15_000
// Given up on sooner, the second leg says nothing: the direct path may just have won.
const UNOPENED_FAILURE_MS = 5_000
// How long a busy answer on one leg waits for the leg that may hold the credential's try.
const BUSY_HOLD_MS = 5_000

type OpenSocket = (
  url: string,
  events: RelayClientSocketEvents,
  headers?: Record<string, string>
) => RelayClientSocket

type Leg = {
  host: string | null
  startedAt: number
  socket: RelayClientSocket | null
  opened: boolean
  failed: boolean
  busyHello: unknown
  close: { code: number; reason: string } | null
}

/** Opens a relay socket; one of our front doors is backed by the other when it does not open quickly. */
export function openRelaySocketWithFallback(
  url: string,
  events: RelayClientSocketEvents,
  headers: Record<string, string> | undefined,
  open: OpenSocket,
  memory: RelayFrontDoorMemory
): RelayClientSocket {
  const otherUrl = otherRelayFrontDoorUrl(url)
  return otherUrl
    ? new FrontDoorRaceSocket([url, otherUrl], events, headers, open, memory)
    : open(url, events, headers)
}

// Only the leading leg carries the credential in its upgrade headers. The second gets it as its first
// frame, and only by opening first, so on a healthy network it never reaches the computer. If the
// leading leg is then still in flight, both stay until one is answered: closing it could strand an
// invite whose only try the edge already gave to it.
class FrontDoorRaceSocket implements RelayClientSocket {
  readonly OPEN = 1
  private legs: Leg[] = []
  /** The leg the caller writes to. */
  private active: Leg | null = null
  private winner: Leg | null = null
  private secondUrl: string | null = null
  private dialingSecond = false
  private closed = false
  private errorReported = false
  private closeReported = false
  private answered = false
  private openedAt = 0
  private beatenHost: string | null = null
  private timer: ReturnType<typeof setTimeout> | null = null

  constructor(
    private readonly urls: [string, string],
    private readonly events: RelayClientSocketEvents,
    private readonly headers: Record<string, string> | undefined,
    private readonly open: OpenSocket,
    private readonly memory: RelayFrontDoorMemory
  ) {
    const preferred = memory.preferredHost()
    if (preferred) {
      void preferred.then((host) => this.start(host))
    } else {
      this.start(null)
    }
  }

  get readyState(): number {
    return this.active?.socket?.readyState ?? (this.closed ? 3 : 0)
  }

  get bufferedAmount(): number {
    return this.active?.socket?.bufferedAmount ?? 0
  }

  send(frame: string | Uint8Array): void {
    this.active?.socket?.send(frame)
  }

  close(): void {
    if (this.closed) {
      return
    }
    this.closed = true
    this.clearTimer()
    const openedHost = this.active?.host
    if (openedHost && !this.answered && Date.now() - this.openedAt >= SILENT_OPEN_MS) {
      void this.memory.noteSilent(openedHost)
    } else if (!this.active && !this.errorReported && this.secondHadItsChance()) {
      void this.memory.noteBothFailed()
    }
    this.legs.forEach((leg) => leg.socket?.close())
  }

  private start(preferredHost: string | null): void {
    if (this.closed) {
      return
    }
    const [given, other] = this.urls
    const otherLeads = preferredHost !== null && preferredHost === relayFrontDoorHost(other)
    const leaderUrl = otherLeads ? other : given
    this.secondUrl = otherLeads ? given : other
    this.timer = setTimeout(() => void this.dialSecond(), FRONT_DOOR_STAGGER_MS)
    this.dial(leaderUrl, this.headers)
  }

  private async dialSecond(): Promise<void> {
    this.clearTimer()
    const url = this.secondUrl
    this.secondUrl = null
    if (!url) {
      return
    }
    this.dialingSecond = true
    const allowed = await this.memory.mayDialSecond()
    this.dialingSecond = false
    if (this.closed || this.active) {
      return
    }
    if (allowed) {
      this.dial(url)
    } else {
      this.reportIfAllFailed()
    }
  }

  private dial(url: string, headers?: Record<string, string>): void {
    const leg: Leg = {
      host: relayFrontDoorHost(url),
      startedAt: Date.now(),
      socket: null,
      opened: false,
      failed: false,
      busyHello: null,
      close: null
    }
    this.legs.push(leg)
    const whileLive = (handle: () => void): void => {
      if (!this.closed && this.legs.includes(leg)) {
        handle()
      }
    }
    try {
      leg.socket = this.open(
        url,
        {
          onOpen: () => whileLive(() => this.opened(leg)),
          onMessage: (data) => whileLive(() => this.message(leg, data)),
          onError: () => whileLive(() => this.failed(leg)),
          onClose: (code, reason) =>
            whileLive(() => {
              leg.close = { code, reason }
              this.failed(leg)
            })
        },
        headers
      )
    } catch {
      leg.close = { code: 1006, reason: '' }
      this.failed(leg)
    }
  }

  private opened(leg: Leg): void {
    leg.opened = true
    this.clearTimer()
    this.secondUrl = null
    const rival = this.rivalOf(leg)
    if (rival?.opened) {
      return
    }
    // A second leg that has not opened holds no credential; a leading one may.
    if (!rival || leg === this.legs[0]) {
      this.settle(leg)
    }
    this.activate(leg)
  }

  private activate(leg: Leg): void {
    if (this.active !== leg) {
      this.active = leg
      this.openedAt = Date.now()
      this.events.onOpen()
    }
  }

  private settle(leg: Leg): void {
    const leader = this.legs[0]
    if (leader && leader !== leg) {
      this.beatenHost = leader.host
      console.log('[relay] second front door won', {
        host: leg.host,
        leaderFailed: leader.failed
      })
    }
    this.clearTimer()
    this.winner = leg
    const losers = this.legs.filter((other) => other !== leg)
    this.legs = [leg]
    losers.forEach((loser) => loser.socket?.close())
  }

  private message(leg: Leg, data: unknown): void {
    if (this.winner !== leg) {
      if (this.rivalOf(leg) && isBusyRelayHello(data)) {
        leg.busyHello = data
        leg.failed = true
        this.timer = setTimeout(() => this.deliverBusy(leg), BUSY_HOLD_MS)
        return
      }
      this.settle(leg)
      this.activate(leg)
    }
    if (!this.answered) {
      this.noteAnswered(leg)
    }
    this.events.onMessage(data)
  }

  private deliverBusy(leg: Leg): void {
    this.settle(leg)
    this.activate(leg)
    this.noteAnswered(leg)
    this.events.onMessage(leg.busyHello)
    this.report(leg)
  }

  private failed(leg: Leg): void {
    leg.failed = true
    if (this.winner !== leg) {
      this.failedUndecided(leg)
      return
    }
    // A relay close code is an answer; a link dropped before any frame is not.
    if (!this.answered && leg.close && leg.close.code >= 4000) {
      this.noteAnswered(leg)
    }
    this.report(leg)
  }

  private failedUndecided(leg: Leg): void {
    const rival = this.rivalOf(leg)
    if (rival?.opened) {
      this.settle(rival)
      this.activate(rival)
    } else if (!rival) {
      const busy = this.legs.find((other) => other.busyHello !== null)
      if (busy) {
        this.deliverBusy(busy)
      } else {
        void this.dialSecond()
        this.reportIfAllFailed()
      }
    }
  }

  private rivalOf(leg: Leg): Leg | undefined {
    return this.legs.find((other) => other !== leg && !other.failed)
  }

  private reportIfAllFailed(): void {
    const leader = this.legs[0]
    if (!leader || this.dialingSecond || this.legs.some((leg) => !leg.failed)) {
      return
    }
    if (this.legs.length > 1 && !this.errorReported) {
      void this.memory.noteBothFailed()
    }
    // The leading leg names the failure, as a single dial's did.
    this.report(leader)
  }

  private report(leg: Leg): void {
    if (!this.errorReported) {
      this.errorReported = true
      this.events.onError()
    }
    if (leg.close && !this.closeReported) {
      this.closeReported = true
      this.events.onClose(leg.close.code, leg.close.reason)
    }
  }

  private secondHadItsChance(): boolean {
    const second = this.legs[1]
    return second !== undefined && Date.now() - second.startedAt >= UNOPENED_FAILURE_MS
  }

  private noteAnswered(leg: Leg): void {
    this.answered = true
    if (leg.host) {
      void this.memory.noteAnswered(leg.host, this.beatenHost)
    }
  }

  private clearTimer(): void {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
  }
}
