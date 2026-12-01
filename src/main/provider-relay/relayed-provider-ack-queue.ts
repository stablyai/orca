import type { Readable } from 'node:stream'
import { jsonProperty } from '../../shared/json-stream/json-value-property'
import { relayAckFlags, type ProviderRelayAckFlags } from './relayed-provider-cut-keys'

/**
 * The provider's view of its open streamed items: it sees every agent line with its seq before the
 * line is handed on, and names the seq of the earliest item still open. Acks stay below it, so a
 * reattach replays that item whole onto its own row (rows are keyed by the provider's own ids).
 */
export type ProviderRelayAckFloor = {
  observe: (seq: number, line: string) => void
  /** The first line still needed after a crash, for an ack covering lines through `through`;
   *  items starting at or before `released` (let go already) are held no more. */
  floor: (through?: number, released?: number) => number | null
  /** True once after the floor rose past an open item's start on purpose (its replay will be cut). */
  tookCut?: () => boolean
  /** A forced ack (the daemon's file cap) released everything through `seq`: items it held that
   *  started there can't be kept whole any more, so they hold nothing from now on. */
  released?: (seq: number) => void
  /** The items a cut now splits, as the continuation keys them; a reattach moves exactly those.
   *  `through`: a release lets go of lines through it, splitting items open there too. */
  cutKeys?: (through?: number) => string[]
  /** Given once a way to ask for an ack, for a floor that drops without a new line. */
  wake?: (ack: () => void) => void
  /** Every ack names what a replay would split (`cutKeys`), not only a cut's. */
  namesEveryAck?: boolean
  /** The chat opens without its agent, so a held replay is never acked: at the daemon's cap the
   *  agent waits instead of unsaved lines being let go. */
  keepsHeldReplay?: boolean
}

export type RelayedProviderOutputOptions = {
  ackFloor?: ProviderRelayAckFloor
  stdout: Readable
  /** Holds output until `release()`, except the lines this lets through (answers to new requests). */
  passWhileHeld?: (line: string) => boolean
  /**
   * True once everything handed on is saved; false (streamed text still live) or a rejection
   * leaves it unacked. `force` saves live text first, for when the daemon needs the ack.
   */
  durable?: (force: boolean) => Promise<boolean>
  /** `keepFrom`: the daemon keeps lines from it on for a later attach, though `seq` is received. */
  /**
   * `cut`: this ack gives up an open kept span. `held`: the kept lines are a held replay the
   * journal can't save yet. The reply's `ackedThrough` says how far the daemon really released.
   */
  ack: (seq: number, keepFrom?: number, flags?: ProviderRelayAckFlags) => Promise<unknown>
  /** A shared tick for the next ack (one timer per daemon connection); its own timer otherwise. */
  scheduleAck?: (run: () => void) => () => void
  /** Held output past its cap was let go through `through`: what follows may continue cut items. */
  onHeldCut?: (through: number, dropped: readonly string[]) => void
  /** Called when the held replay pump delivers output after release or a pause. */
  onReplayProgress?: () => void
  /** Called when the held replay pump stalls waiting for a paused or backpressured consumer. */
  onReplayStalled?: () => void
  /** Cap for held output before the oldest half is cut; defaults to `HELD_MAX_CHARS`. */
  heldMaxChars?: number
  /** Cap for held entry count before the oldest half is cut; defaults to `HELD_MAX_ENTRIES`. */
  heldMaxEntries?: number
}

/** Acks batch this long after output; the daemon asks sooner (relayAckWanted) when it holds a lot. */
const ACK_DELAY_MS = 1_000

export function ownAckTimer(run: () => void): () => void {
  const timer = setTimeout(run, ACK_DELAY_MS)
  timer.unref?.()
  return () => clearTimeout(timer)
}

/**
 * One ack runs with at most one waiting behind it: later asks join the waiting one (a forced ask
 * makes it forced), which reads the output's state only when it runs.
 */
export class RelayedProviderAckQueue {
  private running: Promise<void> = Promise.resolve()
  private waiting: { force: boolean; done: Promise<void> } | null = null

  constructor(private readonly ackNow: (force: boolean) => Promise<void>) {}

  ack(force: boolean): Promise<void> {
    if (this.waiting) {
      this.waiting.force ||= force
      return this.waiting.done
    }
    const next = { force, done: Promise.resolve() }
    next.done = this.running.then(() => {
      if (this.waiting === next) {
        this.waiting = null
      }
      return this.ackNow(next.force)
    })
    this.waiting = next
    this.running = next.done.catch(() => {})
    return next.done
  }
}

export type RelayAckPlan = {
  target: number
  keepFrom: number | null
  heldFrom: number | null
  names: boolean
  unsaved: boolean
  idle: boolean
}

/** Computes the next ack's cursor, keep floor, and idle state from the output's current progress. */
export function planRelayAck(state: {
  force: boolean
  ackFloor: ProviderRelayAckFloor | undefined
  heldFirstAfter: (releasedThrough: number) => number | null
  takenThrough: number
  deliveredSeq: number
  releasedThrough: number
  keptFrom: number | null
  ackedSeq: number
  savedSeq: number
  askedThrough: number
  pendingCut: boolean
}): RelayAckPlan {
  const { force, ackFloor, releasedThrough, keptFrom, ackedSeq, savedSeq, askedThrough } = state
  const held = force && !ackFloor?.keepsHeldReplay
  const heldFrom = held ? state.heldFirstAfter(releasedThrough) : null
  const target = Math.max(state.takenThrough, heldFrom === null ? 0 : state.deliveredSeq)
  const floor = ackFloor?.floor(target, releasedThrough) ?? null
  const usable = floor !== null && floor > releasedThrough && floor <= target
  const keepAt = usable ? Math.min(floor, heldFrom ?? floor) : heldFrom
  const releasing = force && keptFrom !== null && heldFrom === null
  const keepFrom = keepAt !== null && !releasing ? keepAt : null
  const names = ackFloor?.namesEveryAck === true
  const unsaved = names && savedSeq < Math.min(target, askedThrough)
  const idle = target <= ackedSeq && keepFrom === keptFrom && !state.pendingCut
  return { target, keepFrom, heldFrom, names, unsaved, idle }
}

/** Resolves once `ready()` is true or after `timeoutMs`, registering `setWake` while waiting. */
export function awaitRelayCondition(
  ready: () => boolean,
  timeoutMs: number,
  setWake: (wake: (() => void) | null) => void
): Promise<void> {
  if (ready()) {
    return Promise.resolve()
  }
  return new Promise<void>((resolve) => {
    const done = (): void => {
      clearTimeout(timer)
      setWake(null)
      resolve()
    }
    const timer = setTimeout(done, timeoutMs)
    timer.unref?.()
    setWake(() => void (ready() && done()))
  })
}

const seqOf = (value: unknown): number => (typeof value === 'number' ? value : 0)

async function sendRelayAck(args: {
  ack: RelayedProviderOutputOptions['ack']
  ackFloor: ProviderRelayAckFloor | undefined
  cut: boolean
  spooled: boolean
  keepFrom: number | null
  target: number
  savedSeq: number
}): Promise<number> {
  const { ack, ackFloor, cut, spooled, keepFrom, target, savedSeq } = args
  const flags = relayAckFlags(ackFloor, cut, spooled, keepFrom, target, savedSeq)
  const reply = await (keepFrom === null && Object.keys(flags).length === 0
    ? ack(target)
    : ack(target, keepFrom ?? undefined, flags))
  const acked = seqOf(jsonProperty(reply, 'ackedThrough'))
  const truncated = seqOf(jsonProperty(reply, 'truncatedThrough'))
  return Math.max(keepFrom !== null && acked >= keepFrom ? acked : 0, truncated)
}

export type RelayAckCursor = {
  ackedSeq: number
  savedSeq: number
  keptFrom: number | null
  releasedThrough: number
  askedThrough: number
  pendingCut: boolean
}

export async function runRelayAck(args: {
  force: boolean
  options: RelayedProviderOutputOptions
  cursor: RelayAckCursor
  heldFirstAfter: (releasedThrough: number) => number | null
  takenThrough: () => number
  deliveredSeq: number
  stopped: () => boolean
  scheduleAck: () => void
}): Promise<void> {
  const { force, options, cursor, deliveredSeq } = args
  try {
    const plan = planRelayAck({
      force,
      ackFloor: options.ackFloor,
      heldFirstAfter: args.heldFirstAfter,
      takenThrough: args.takenThrough(),
      deliveredSeq,
      releasedThrough: cursor.releasedThrough,
      keptFrom: cursor.keptFrom,
      ackedSeq: cursor.ackedSeq,
      savedSeq: cursor.savedSeq,
      askedThrough: cursor.askedThrough,
      pendingCut: cursor.pendingCut
    })
    if ((plan.idle && !plan.unsaved) || args.stopped()) {
      return
    }
    await new Promise((resolve) => setImmediate(resolve))
    if (args.stopped()) {
      return
    }
    const owed = force || plan.unsaved || cursor.ackedSeq < cursor.askedThrough
    const taken = args.takenThrough()
    const durable = (await options.durable?.(owed)) !== false
    if (args.stopped() || (!durable && (plan.keepFrom === null || plan.names))) {
      return
    }
    cursor.savedSeq = Math.max(cursor.savedSeq, durable && owed ? Math.min(plan.target, taken) : 0)
    cursor.pendingCut ||= options.ackFloor?.tookCut?.() === true
    const cut = cursor.pendingCut || (force && plan.keepFrom === null && cursor.keptFrom !== null)
    const released = await sendRelayAck({
      ack: options.ack,
      ackFloor: options.ackFloor,
      cut,
      spooled: plan.heldFrom !== null || !durable,
      keepFrom: plan.keepFrom,
      target: plan.target,
      savedSeq: cursor.savedSeq
    })
    cursor.ackedSeq = Math.max(cursor.ackedSeq, plan.target)
    cursor.pendingCut = false
    cursor.keptFrom = plan.keepFrom
    if (force && plan.keepFrom === null) {
      cursor.releasedThrough = Math.max(cursor.releasedThrough, plan.target)
      options.ackFloor?.released?.(plan.target)
    }
    if (released > cursor.releasedThrough) {
      cursor.releasedThrough = released
      options.ackFloor?.released?.(released)
      cursor.pendingCut = true
      args.scheduleAck()
    }
  } catch {
    // Unacked output is replayed on the next attach; a later ack covers it.
  }
}
