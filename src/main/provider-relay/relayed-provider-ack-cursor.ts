import { jsonProperty } from '../../shared/json-stream/json-value-property'
import { relayAckFlags, type ProviderRelayAckFlags } from './relayed-provider-cut-keys'

/** The provider's view of its open streamed items, used to replay each one whole after a crash. */
export type ProviderRelayAckFloor = {
  observe: (seq: number, line: string) => void
  /** The earliest line needed through `through`; lines through `released` are already gone. */
  floor: (through?: number, released?: number) => number | null
  /** True once after the floor rose past an open item's start on purpose. */
  tookCut?: () => boolean
  /** A forced ack gave up the lines through `seq`, so their items hold nothing any more. */
  released?: (seq: number) => void
  /** The continuation keys of items a cut splits, including items open through `through`. */
  cutKeys?: (through?: number) => string[]
  /** Given once a way to ask for an ack, for a floor that drops without a new line. */
  wake?: (ack: () => void) => void
  /** Every ack names what a replay would split (`cutKeys`), not only a cut's. */
  namesEveryAck?: boolean
  /** Held replay waits at the daemon's cap until the chat can save it. */
  keepsHeldReplay?: boolean
}

export type RelayedProviderAckOptions = {
  ackFloor?: ProviderRelayAckFloor
  /** True once the journal has saved everything handed on; forced barriers also save live text. */
  durable?: (force: boolean) => Promise<boolean>
  /** The daemon keeps lines from `keepFrom` on even though it received them through `seq`. */
  ack: (
    seq: number,
    keepFrom?: number,
    flags?: ProviderRelayAckFlags,
    signal?: AbortSignal
  ) => Promise<unknown>
  /** One cadence timer per daemon connection. */
  scheduleAck?: (run: () => void) => () => void
  /** During hand-off only the final, explicit flush can ack. */
  canScheduleAck?: () => boolean
}

/** `openedSpan`: a short answer to this ask opened the kept span, so later acks still keep it. */
type Ask = { through: number; openedSpan: boolean; reached?: true }

type Ack = {
  target: number
  keepFrom: number | null
  held: boolean
  ask: Ask | null
  cutsSpan: boolean
  names: boolean
}

const seqOf = (value: unknown): number => (typeof value === 'number' ? value : 0)

/** What this attachment received, saved and released, including the daemon's outstanding ask. */
export class RelayedProviderAckCursor {
  private ackedSeq = 0
  releasedThrough = 0
  private savedSeq = 0
  private keptFrom: number | null = null
  private asked: Ask | null = null
  private releaseFloor = false
  pendingCut = false

  get forced(): boolean {
    return this.asked !== null
  }

  restart(fromSeq: number | undefined, pushedSeq: number): void {
    if (fromSeq === undefined) {
      // A held ack could have covered lines the new attachment has to replay.
      this.ackedSeq = Math.min(this.ackedSeq, pushedSeq)
    } else {
      this.asked = null
      this.releaseFloor = false
      this.ackedSeq = this.savedSeq = this.releasedThrough = fromSeq
      this.keptFrom = null
      this.pendingCut = false
    }
  }

  ask(through: number, releaseFloor = false): void {
    this.releaseFloor ||= releaseFloor
    if (through > this.ackedSeq || this.keptFrom !== null) {
      // A new object: an ack already under way must not count as this ask's answer.
      this.asked = { through: Math.max(this.asked?.through ?? 0, through), openedSpan: false }
    }
  }

  ackedThrough(seq: number): boolean {
    return this.keptFrom === null && this.ackedSeq >= seq
  }

  needsAck(pushedSeq: number): boolean {
    return !this.ackedThrough(pushedSeq) || this.forced || this.pendingCut
  }

  onTaken(seq: number): boolean {
    return seq > this.ackedSeq || (seq === this.ackedSeq && this.forced && this.keptFrom !== null)
  }

  /** True once per ask, when the reader has taken every line the daemon asked about. */
  reachedAsk(seq: number): boolean {
    if (!this.asked || this.asked.reached || seq < this.asked.through) {
      return false
    }
    return (this.asked.reached = true)
  }

  plan(
    target: number,
    heldFrom: number | null,
    save: boolean,
    ackFloor?: ProviderRelayAckFloor
  ): Ack | null {
    if (target < this.ackedSeq) {
      return null
    }
    const ask = this.asked
    const floor = ackFloor?.floor(target, this.releasedThrough) ?? null
    const usable = floor !== null && floor > this.releasedThrough && floor <= target
    const keepAt = usable ? Math.min(floor, heldFrom ?? floor) : heldFrom
    // The first forced ack can start keeping an open item; a later ask or exit releases that span.
    const held = heldFrom !== null
    const cutsSpan = !held && ask?.openedSpan === false && this.keptFrom !== null
    const keepFrom = cutsSpan || (this.releaseFloor && !held) ? null : keepAt
    const names = ackFloor?.namesEveryAck === true
    const unsaved = names && (ask !== null || save) && this.savedSeq < target
    const idle = target === this.ackedSeq && keepFrom === this.keptFrom && !this.pendingCut
    return idle && !unsaved ? null : { target, keepFrom, held, ask, cutsSpan, names }
  }

  flags(
    ack: Ack,
    durable: boolean,
    save: boolean,
    taken: number,
    ackFloor?: ProviderRelayAckFloor
  ) {
    const { target, keepFrom, held } = ack
    if (durable && save) {
      this.savedSeq = Math.max(this.savedSeq, Math.min(target, taken))
    }
    this.pendingCut ||= ackFloor?.tookCut?.() === true
    const cut = this.pendingCut || ack.cutsSpan
    const flags = relayAckFlags(ackFloor, cut, held || !durable, keepFrom, target, this.savedSeq)
    return Object.keys(flags).length === 0 ? undefined : flags
  }

  applied(ack: Ack, reply: unknown, durable: boolean, ackFloor?: ProviderRelayAckFloor): void {
    const { target, keepFrom, ask, held } = ack
    // The first ask can open a span when no previously kept lines were owed.
    const openedSpan =
      ask !== null &&
      durable &&
      !held &&
      keepFrom !== null &&
      (this.keptFrom === null || ask.openedSpan)
    this.ackedSeq = Math.max(this.ackedSeq, target)
    this.pendingCut = false
    this.keptFrom = keepFrom
    const ackedThrough = jsonProperty(reply, 'ackedThrough')
    const fullyReleased =
      keepFrom === null && (typeof ackedThrough !== 'number' || ackedThrough >= target)
    if (ask) {
      ask.openedSpan = openedSpan
    }
    if ((fullyReleased || openedSpan) && this.asked !== null && target >= this.asked.through) {
      this.asked = null
    }
    if (ask && fullyReleased) {
      this.releasedThrough = Math.max(this.releasedThrough, target)
      ackFloor?.released?.(target)
    }
    // A daemon cap can also release kept lines. Record the cut on the next ack.
    const acked = seqOf(ackedThrough)
    const truncated = seqOf(jsonProperty(reply, 'truncatedThrough'))
    const released = Math.max(keepFrom !== null && acked >= keepFrom ? acked : 0, truncated)
    if (released > this.releasedThrough) {
      this.releasedThrough = released
      ackFloor?.released?.(released)
      this.pendingCut = true
    }
  }
}
