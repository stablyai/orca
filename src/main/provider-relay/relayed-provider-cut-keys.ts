import type { Readable } from 'node:stream'
import {
  RELAY_CUT_KEY_MAX_CHARS,
  RELAY_CUT_KEYS_MAX
} from '../daemon/protocol/daemon-provider-relay-protocol'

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
  ack: (seq: number, keepFrom?: number, flags?: ProviderRelayAckFlags) => Promise<unknown>
  /** A shared tick for the next ack (one timer per daemon connection); its own timer otherwise. */
  scheduleAck?: (run: () => void) => () => void
  /** Held output past its cap was let go through `through`: what follows may continue cut items. */
  onHeldCut?: (through: number) => void
  /** Cap for pre-release held output and in-release tail buffering (defaults to 64 MiB). */
  heldMaxChars?: number
  /** Entry cap for held output (defaults to 131,072). */
  heldMaxEntries?: number
  /** Called once `release()` drains the buffered prefix after shedding tail lines under backpressure. */
  onTailOverflow?: () => void
  /** Called when `release()` makes forward progress pushing held lines. */
  onHoldProgress?: () => void
}

/** The floor's cut keys, or none (the reattach guesses) when they are past what the daemon takes. */
export function boundedCutKeys(
  floor: ProviderRelayAckFloor | undefined,
  through: number | undefined
): string[] | null {
  // An empty list names nothing cut, which a reattach can rely on; only an unnamed one is guessed.
  const keys = floor?.cutKeys?.(through)
  return keys &&
    keys.length <= RELAY_CUT_KEYS_MAX &&
    keys.every((key) => key.length <= RELAY_CUT_KEY_MAX_CHARS)
    ? keys
    : null
}

export type ProviderRelayAckFlags = {
  cut?: true
  held?: true
  cutKeys?: string[]
  savedThrough?: number
}

/** An ack's flags: a cut's names, or, for a floor naming on every ack, what a replay would split
 *  (a release through `target`, without `keepFrom`, splits what is open there too), with where
 *  the journal saved through: a named item's lines to there aren't replayed onto its row again. */
export function relayAckFlags(
  floor: ProviderRelayAckFloor | undefined,
  cut: boolean,
  held: boolean,
  keepFrom: number | null,
  target: number,
  savedThrough: number
): ProviderRelayAckFlags {
  const everyAck = floor?.namesEveryAck === true
  const cutKeys =
    cut || everyAck ? boundedCutKeys(floor, keepFrom === null ? target : undefined) : null
  return {
    ...(cut ? { cut: true as const } : {}),
    ...(held ? { held: true as const } : {}),
    ...(cutKeys ? { cutKeys } : {}),
    ...(cutKeys || everyAck ? { savedThrough } : {})
  }
}
