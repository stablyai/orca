import type {
  RelayClientSocket,
  RelayClientSocketEvents,
  RelayCredentialKind
} from '#shared/remote-runtime/relay/client/relay-client-platform'
import { MOBILE_RELAY_CLOSE_CODE } from '#shared/remote-runtime/relay/mobile-relay-close-codes'
import { closeEvidence, createLeg, retireLeg, type Leg } from './relay-front-door-leg'
import type { RelayFrontDoorMemory } from './relay-front-door-memory'
import { BUSY_RELAY_HELLO, isRefusedInviteHello } from './relay-refused-invite-hello'
import { otherRelayFrontDoorUrl, relayFrontDoorHost } from './relay-front-doors'

// A healthy open is DNS, TCP, TLS and one edge round trip.
// Past this the second front door is dialed too; much sooner, slow but working links would dial both.
const FRONT_DOOR_STAGGER_MS = 3_500
// The edge answers within its 10 s attach deadline even when the computer does not.
const SILENT_OPEN_MS = 15_000
// Given up on sooner, the second leg says nothing: the direct path may just have won.
const UNOPENED_FAILURE_MS = 5_000
// How long one leg's refusal or cut waits for the leg that may hold the invite's try.
const REFUSAL_HOLD_MS = 5_000
// Once the given address has failed, how long the other may take to open before the failure is reported.
const LAST_LEG_OPEN_MS = 5_000
// On every upgrade to an address the phone was not given, so the edge can refuse those alone (403).
const ADDED_ADDRESS_HEADER = { 'x-orca-relay-fallback': '1' }

type OpenSocket = (
  url: string,
  events: RelayClientSocketEvents,
  headers?: Record<string, string>
) => RelayClientSocket

/** Opens a relay socket; one of our front doors is backed by the other when it does not open quickly. */
export function openRelaySocketWithFallback(
  url: string,
  events: RelayClientSocketEvents,
  headers: Record<string, string> | undefined,
  credentialKind: RelayCredentialKind | undefined,
  open: OpenSocket,
  memory: RelayFrontDoorMemory
): RelayClientSocket {
  const otherUrl = otherRelayFrontDoorUrl(url)
  return otherUrl
    ? new FrontDoorRaceSocket(
        [url, otherUrl],
        events,
        headers,
        credentialKind !== 'resume',
        open,
        memory
      )
    : open(url, events, headers)
}

// While the leading leg is in flight only it carries the credential in its upgrade headers; the second
// presents it by opening first. A resume credential admits any number of tries, so the first leg to
// open ends the race. An invite admits one: closing a leading leg still in flight could strand the try
// the edge gave it, so for an invite both stay until one is answered.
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
  // The leading leg ended without the relay's word, so the edge may still hold an invite for it.
  private leaderUnanswered = false
  private timer: ReturnType<typeof setTimeout> | null = null
  // The network this dial began on; a phone that moves meanwhile learns nothing about the new one.
  private readonly network: Promise<string | null>

  constructor(
    private readonly urls: [string, string],
    private readonly events: RelayClientSocketEvents,
    private readonly headers: Record<string, string> | undefined,
    private readonly singleUse: boolean,
    private readonly open: OpenSocket,
    private readonly memory: RelayFrontDoorMemory
  ) {
    this.network = memory.readNetwork()
    const preferred = memory.preferredHost(this.network)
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
      void this.memory.noteSilent(openedHost, this.network)
      this.forgetUnheardLead()
    } else if (!this.active && !this.errorReported && this.secondHadItsChance()) {
      void this.memory.noteBothFailed(this.network)
    }
    this.legs.forEach(retireLeg)
  }

  private start(preferredHost: string | null): void {
    if (this.closed) {
      return
    }
    const [given, other] = this.urls
    const otherLeads = preferredHost !== null && preferredHost === relayFrontDoorHost(other)
    const leaderUrl = otherLeads ? other : given
    this.secondUrl = otherLeads ? given : other
    this.timer = setTimeout(() => void this.dialSecond(false), FRONT_DOOR_STAGGER_MS)
    this.dial(leaderUrl, this.headers)
  }

  private async dialSecond(leaderFailed: boolean): Promise<void> {
    this.clearTimer()
    const url = this.secondUrl
    this.secondUrl = null
    if (!url) {
      return
    }
    this.dialingSecond = true
    // A leading leg silent for the whole stagger is what a blocked network looks like: always try.
    const allowed =
      !leaderFailed || this.isGiven(url) || (await this.memory.mayDialSecondAtOnce(this.network))
    this.dialingSecond = false
    if (this.closed || this.active) {
      return
    }
    if (allowed) {
      const leaderGone = this.legs[0]?.failed === true
      this.dial(url, leaderGone ? this.headers : undefined)
      if (leaderGone) {
        this.boundLastLeg()
      }
    } else {
      this.reportIfAllFailed()
    }
  }

  private isGiven(url: string): boolean {
    return url === this.urls[0]
  }

  // The phone would have waited for the given address anyway; only an added one is cut short.
  private boundLastLeg(): void {
    const last = this.legs.find((leg) => !leg.failed)
    if (!last || last.given || last.opened) {
      return
    }
    this.clearTimer()
    this.timer = setTimeout(() => {
      this.timer = null
      last.failed = true
      retireLeg(last)
      this.reportIfAllFailed()
    }, LAST_LEG_OPEN_MS)
  }

  private dial(url: string, credentialHeaders?: Record<string, string>): void {
    const given = this.isGiven(url)
    const leg = createLeg(url, given, credentialHeaders !== undefined)
    const headers = given ? credentialHeaders : { ...credentialHeaders, ...ADDED_ADDRESS_HEADER }
    this.legs.push(leg)
    const whileLive = (handle: () => void): void => {
      if (!leg.retired) {
        handle()
      }
    }
    try {
      leg.socket = this.open(
        url,
        {
          onOpen: () => (leg.retired ? leg.socket?.close() : this.opened(leg)),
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
    if (!rival || leg === this.legs[0] || !this.singleUse) {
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
      this.leaderUnanswered = !leader.refused
    }
    this.clearTimer()
    this.winner = leg
    const losers = this.legs.filter((other) => other !== leg)
    this.legs = [leg]
    losers.forEach(retireLeg)
  }

  private message(leg: Leg, data: unknown): void {
    leg.heard = true
    if (this.winner !== leg) {
      if (this.rivalOf(leg) && isRefusedInviteHello(data)) {
        // An open rival is waiting on the computer: it is the one to keep, for as long as the edge gives it.
        leg.refused = true
        this.failed(leg)
        return
      }
      this.settle(leg)
      this.activate(leg)
    }
    this.noteAnswered(leg)
    // On a network that blocks the leading door a dead invite reads as busy too, until it expires.
    const unproven = this.singleUse && this.leaderUnanswered && isRefusedInviteHello(data)
    this.events.onMessage(unproven ? BUSY_RELAY_HELLO : data)
  }

  private hold(leg: Leg): void {
    leg.failed = true
    this.timer ??= setTimeout(() => this.release(leg), REFUSAL_HOLD_MS)
  }

  private release(leg: Leg): void {
    this.settle(leg)
    if (leg.refused) {
      this.activate(leg)
      this.noteAnswered(leg)
      leg.close = { code: MOBILE_RELAY_CLOSE_CODE.LIMIT_EXCEEDED, reason: '' }
      this.events.onMessage(BUSY_RELAY_HELLO)
    }
    this.failed(leg)
  }

  private failed(leg: Leg): void {
    leg.failed = true
    if (this.winner !== leg) {
      this.failedUndecided(leg)
      return
    }
    // A relay close code is an answer, even one that is no verdict on the credential; a dropped link is not.
    if (leg.close && leg.close.code >= 4000) {
      this.noteAnswered(leg)
    }
    this.forgetUnheardLead()
    leg.close = closeEvidence(leg)
    this.report(leg)
  }

  // A remembered address that opens and then says nothing would otherwise lead every later dial.
  private forgetUnheardLead(): void {
    const lead = this.winner
    if (lead?.host && !lead.given && !this.answered && !this.beatenHost) {
      void this.memory.forgetLead(lead.host, this.network)
    }
  }

  private failedUndecided(leg: Leg): void {
    if (leg === this.legs[0] && !leg.given && leg.host) {
      void this.memory.forgetLead(leg.host, this.network)
    }
    const rival = this.rivalOf(leg)
    if (rival?.opened) {
      this.settle(rival)
      this.activate(rival)
    } else if (rival) {
      // The caller saw this leg open, so a leading leg that never answers must not leave it waiting.
      if (leg.opened) {
        this.hold(leg)
      } else {
        this.boundLastLeg()
      }
    } else {
      const refused = this.legs.find((other) => other.refused)
      if (refused) {
        this.release(refused)
      } else {
        void this.dialSecond(true)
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
      void this.memory.noteBothFailed(this.network)
    }
    // The given address names the failure, as a single dial's did.
    this.report(this.legs.find((leg) => leg.given) ?? leader)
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
    if (this.answered) {
      return
    }
    this.answered = true
    if (this.beatenHost) {
      console.log('[relay] second front door won', { host: leg.host })
    }
    if (leg.host) {
      void this.memory.noteAnswered(leg.host, this.beatenHost, this.network)
    }
  }

  private clearTimer(): void {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
  }
}
