import { randomUUID } from 'node:crypto'
import { jsonProperty } from '../../shared/json-stream/json-value-property'
import type {
  ProviderRelayAckWantedEvent,
  ProviderRelayAttachResult,
  ProviderRelayDataEvent,
  ProviderRelayExit,
  ProviderRelayExitEvent
} from '../daemon/protocol/daemon-provider-relay-protocol'
import { DaemonConnectionLostError } from '../daemon/protocol/daemon-errors'

type CurrentAttach = {
  id: string
  /** This attach's pieces are known to carry its ID: its reply echoed it, or a piece arrived tagged. */
  tagged: boolean
  /** Untagged events routed while `tagged`: a daemon that should stamp them did not. */
  untagged: number
  /** Events of a superseded attach dropped while this one is current. */
  dropped: number
}

/** Every relay event the channel routes. */
export type RelayChannelEvent =
  | ProviderRelayDataEvent
  | ProviderRelayAckWantedEvent
  | ProviderRelayExitEvent

const RELAY_CHANNEL_EVENTS: ReadonlySet<unknown> = new Set([
  'relayData',
  'relayPending',
  'relayInitialize',
  'relayAckWanted',
  'relayKept',
  'relayExit'
])

export function isRelayChannelEvent(raw: unknown): raw is RelayChannelEvent {
  return (
    jsonProperty(raw, 'type') === 'event' &&
    typeof jsonProperty(raw, 'sessionId') === 'string' &&
    RELAY_CHANNEL_EVENTS.has(jsonProperty(raw, 'event'))
  )
}

/** How long a retry that found its relay removed waits for the stalled attach's exit to arrive. */
const STALE_EXIT_WAIT_MS = 2_000

type LinePiece = { seq: number; line: string; more?: true }

/**
 * Each relay's long lines, joined from their pieces (`more: true`) until the piece without it, and
 * the attach its events belong to (STA-19116). A daemon that echoes `attachmentId` stamps it on every
 * event of the attach (line pieces, `relayAckWanted`, `relayExit`), so a superseded attach's stray
 * remainder or stale exit is dropped instead of reaching the current attach, which replays the record
 * whole and is sent the exit again. Events without an ID (an older daemon) route exactly as before
 * and are never dropped.
 */
export class ProviderRelayLinePieces {
  private readonly partial = new Map<string, { seq: number; pieces: string[] }>()
  private readonly current = new Map<string, CurrentAttach>()
  /** Relays whose daemon echoed an attach's ID: it tags their events, so a retry is safe. */
  private readonly echoing = new Set<string>()
  /** The last exit a superseded attach sent: a removed relay's only record of its outcome. */
  private readonly staleExits = new Map<string, ProviderRelayExit>()
  /** Waits for a stale exit still on the stream socket (see waitForStaleExit). */
  private readonly exitWaiters = new Map<string, () => void>()

  /** Sends a new attach with a fresh ID; its half-joined line, if any, is gone. */
  async attach(
    relayId: string,
    send: (attachmentId: string) => Promise<ProviderRelayAttachResult>
  ): Promise<ProviderRelayAttachResult> {
    this.partial.delete(relayId)
    const id = randomUUID()
    const previous = this.current.get(relayId)
    const current: CurrentAttach = { id, tagged: false, untagged: 0, dropped: 0 }
    this.current.set(relayId, current)
    let result: ProviderRelayAttachResult
    try {
      result = await send(id)
    } catch (error) {
      // An attach the daemon never got (no connection) supersedes nothing: the ID stays unreachable.
      // Two overlapping such attaches can't happen: the reattach that sends them runs one at a time.
      if (error instanceof DaemonConnectionLostError && this.current.get(relayId) === current) {
        void (previous ? this.current.set(relayId, previous) : this.current.delete(relayId))
      }
      throw error
    }
    current.tagged ||= result.attachmentId === id
    void (result.attachmentId === id && this.echoing.add(relayId))
    return result
  }

  forget(relayId: string): void {
    this.partial.delete(relayId)
    this.current.delete(relayId)
    this.echoing.delete(relayId)
    this.staleExits.delete(relayId)
    this.exitWaiters.get(relayId)?.()
  }

  /** This relay's daemon echoed an attach's ID, so it stamps every event with its attach. */
  echoes(relayId: string): boolean {
    return this.echoing.has(relayId)
  }

  /** The exit a superseded attach sent, once: delivered when the newer attach finds the relay gone. */
  takeStaleExit(relayId: string): ProviderRelayExit | undefined {
    const exit = this.staleExits.get(relayId)
    this.staleExits.delete(relayId)
    return exit
  }

  /**
   * The stale exit of a relay whose daemon tags its events, waiting up to `waitMs` for it: it comes
   * on the stream socket and "Relay not found" on the control socket, and nothing orders the two.
   * Settles as soon as it arrives.
   */
  async waitForStaleExit(
    relayId: string,
    waitMs = STALE_EXIT_WAIT_MS
  ): Promise<ProviderRelayExit | undefined> {
    if (!this.echoing.has(relayId)) {
      return undefined
    }
    if (!this.staleExits.has(relayId)) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(done, waitMs)
        timer.unref?.()
        function done(): void {
          clearTimeout(timer)
          resolve()
        }
        this.exitWaiters.get(relayId)?.()
        this.exitWaiters.set(relayId, done)
      })
      this.exitWaiters.delete(relayId)
    }
    return this.takeStaleExit(relayId)
  }

  /** The stream dropped: no half-joined line can be completed. */
  clear(): void {
    this.partial.clear()
  }

  /** How many untagged events arrived for this relay's tagged attach; they were routed anyway. */
  untaggedOnTaggedAttach(relayId: string): number {
    return this.current.get(relayId)?.untagged ?? 0
  }

  /** How many of a superseded attach's events were dropped while this relay's attach is current. */
  droppedFromSupersededAttach(relayId: string): number {
    return this.current.get(relayId)?.dropped ?? 0
  }

  /** The whole line this piece completes, or null while it is still joining. */
  take(relayId: string, { seq, line, more }: LinePiece): string | null {
    const held = this.partial.get(relayId)
    if (more) {
      if (held && held.seq === seq) {
        held.pieces.push(line)
      } else {
        this.partial.set(relayId, { seq, pieces: [line] })
      }
      return null
    }
    this.partial.delete(relayId)
    return held && held.seq === seq ? held.pieces.join('') + line : line
  }

  /**
   * False only for an event tagged with another attach's ID; each drop is counted and logged, and a
   * dropped `relayExit` is kept (see takeStaleExit). An untagged event is never dropped: once the
   * current attach is known tagged it is counted and logged, so a missing tag cannot lose data.
   */
  admit(event: RelayChannelEvent): boolean {
    const relayId = event.sessionId
    const current = this.current.get(relayId)
    const attachmentId = jsonProperty(event.payload, 'attachmentId')
    if (typeof attachmentId === 'string') {
      if (current && attachmentId !== current.id) {
        if (event.event === 'relayExit') {
          this.staleExits.set(relayId, event.payload)
          this.exitWaiters.get(relayId)?.()
        }
        current.dropped += 1
        if (current.dropped === 1) {
          console.warn('[provider-relay] dropped an event of a superseded attach')
        }
        return false
      }
      if (current) {
        current.tagged = true
      }
      return true
    }
    if (current?.tagged) {
      current.untagged += 1
      if (current.untagged === 1) {
        console.warn('[provider-relay] untagged event on a tagged attach; routed as before')
      }
    }
    return true
  }
}
