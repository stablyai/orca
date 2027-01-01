import type { PtyAttachScreen } from '../../../providers/pty/events'
import type { DaemonCreateOrAttachResult } from '../../protocol/daemon-create-or-attach-result'
import { STREAM_INGEST_TURN_BYTES } from '../../transport/framing/daemon-stream-ingest-turn-bound'
import { STREAM_ENTRY_OVERHEAD_BYTES } from '../../transport/stream/daemon-stream-entry-accounting'
import { daemonAttachScreen } from './daemon-spawn-result-identity'
import { isProvenProcessExit } from '#shared/terminal/pty/lifecycle/terminal-exit-cause'
import { supportsMode2031UnsubscribeFact } from '../../protocol/daemon-protocol-version'
import type { DaemonEvent } from '../../protocol/daemon-stream-events'
import type { DaemonClient } from '../../transport/client/daemon-client'
import type { DaemonPtyEventSubscriptions } from './daemon-pty-event-subscriptions'
import type { DaemonPtyFocusTracker } from './daemon-pty-focus-tracker'
import type { DaemonPtyPendingSpawns } from './daemon-pty-pending-spawns'
import type { DaemonPtySessionExits } from './daemon-pty-session-exits'
import type { DaemonPtySessionInput } from './daemon-pty-session-input'
import type { DaemonPtySessions } from './daemon-pty-sessions'

type EventRoutingParts = {
  client: Pick<DaemonClient, 'protocolVersion'>
  sessions: Pick<
    DaemonPtySessions,
    'incarnations' | 'inputClosed' | 'inventory' | 'wslBootIdentity' | 'wslDistros'
  >
  events: Pick<DaemonPtyEventSubscriptions, 'eachDataListener' | 'emitBackgroundStreamEvent'>
  focusTracker: Pick<DaemonPtyFocusTracker, 'invalidate'>
  pendingSpawns: Pick<DaemonPtyPendingSpawns, 'noteExit'>
  exits: Pick<DaemonPtySessionExits, 'finishObservedExit' | 'finishWslBridgeExit'>
  input: Pick<DaemonPtySessionInput, 'reportClosedInput' | 'acknowledge'>
  markSessionDirty: (sessionId: string) => void
}

/** Hands each event on the daemon's stream to whoever owns it. */
export class DaemonPtyEventRouting {
  private readonly held = new Map<string, { events: DaemonEvent[]; bytes: number }>()

  constructor(private readonly parts: EventRoutingParts) {}

  // The stream socket can beat the control socket carrying the screen that precedes it.
  async screenFirst(
    id: string,
    connection: number | undefined,
    request: () => Promise<DaemonCreateOrAttachResult>,
    claimRequested: boolean
  ): Promise<DaemonCreateOrAttachResult> {
    if (this.parts.sessions.incarnations.has(id) || this.held.has(id)) {
      return request()
    }
    const queue = { events: new Array<DaemonEvent>(), bytes: 0 }
    this.held.set(id, queue)
    let screen
    try {
      const reply = await request()
      screen = daemonAttachScreen(id, reply, connection, claimRequested)
      return reply
    } finally {
      if (this.held.get(id) === queue) {
        this.release(id, queue.events, screen)
      }
    }
  }

  releaseAll(): void {
    this.held.forEach((queue, id) => this.release(id, queue.events))
  }

  private release(id: string, events: DaemonEvent[], screen?: PtyAttachScreen): void {
    this.held.delete(id)
    for (const event of screen ? [screen, ...events] : events) {
      try {
        if ('event' in event) {
          this.dispatch(event)
        } else {
          this.parts.events.emitBackgroundStreamEvent({ kind: 'attachScreen', id, screen: event })
        }
      } catch (error) {
        console.warn('[daemon] Held terminal event failed:', id, error)
      }
    }
    events.length = 0
  }

  handle(raw: unknown): void {
    const event = raw as DaemonEvent
    if (event.type !== 'event') {
      return
    }

    const queue = this.held.get(event.sessionId)
    if (queue) {
      const data = event.event === 'data' ? event.payload.data : JSON.stringify(event.payload)
      queue.bytes += STREAM_ENTRY_OVERHEAD_BYTES + Buffer.byteLength(data)
      if (event.event !== 'exit' && queue.bytes < STREAM_INGEST_TURN_BYTES) {
        queue.events.push(event)
        return
      }
      this.release(event.sessionId, queue.events)
    }
    this.dispatch(event)
  }

  private dispatch(event: DaemonEvent): void {
    if (event.event === 'data') {
      this.parts.markSessionDirty(event.sessionId)
      this.parts.events.eachDataListener((listener) =>
        listener({
          id: event.sessionId,
          data: event.payload.data,
          ...((event.payload.rawLength ?? event.payload.sequenceChars) === undefined
            ? {}
            : { sequenceChars: event.payload.rawLength ?? event.payload.sequenceChars }),
          ...(event.payload.transformed ? { transformed: true } : {}),
          ...(event.payload.consumedColorQuery === true ? { consumedColorQuery: true } : {}),
          ...(event.payload.seq === undefined ? {} : { seq: event.payload.seq })
        })
      )
    } else if (event.event === 'sessionBackgroundMarker') {
      this.parts.events.emitBackgroundStreamEvent({
        id: event.sessionId,
        kind: 'backgroundMarker',
        background: event.payload.background,
        ...(event.payload.scanSeedAnsi !== undefined
          ? { scanSeedAnsi: event.payload.scanSeedAnsi }
          : {}),
        ...(event.payload.mode2031PendingSubscribe
          ? { mode2031PendingSubscribe: true as const }
          : {})
      })
    } else if (event.event === 'dataGap') {
      this.parts.events.emitBackgroundStreamEvent({
        id: event.sessionId,
        kind: 'dataGap',
        droppedChars: event.payload.droppedChars,
        ...(event.payload.sequenceChars === undefined
          ? {}
          : { sequenceChars: event.payload.sequenceChars })
      })
    } else if (event.event === 'transientFact') {
      // Why (#9993): a preserved pre-v29 daemon can retain a stale relay tracker. Its
      // unretractable subscribe is harmful; an unsubscribe is always safe to forward.
      if (
        event.payload.kind === '2031-subscribe' &&
        !supportsMode2031UnsubscribeFact(this.parts.client.protocolVersion)
      ) {
        return
      }
      this.parts.events.emitBackgroundStreamEvent({
        id: event.sessionId,
        kind: 'transientFact',
        fact: event.payload
      })
    } else if (event.event === 'inputAck') {
      this.parts.input.acknowledge(event.sessionId, event.payload)
    } else if (event.event === 'inputClosed') {
      // Kept per incarnation: the report can land before its own spawn reply.
      this.parts.sessions.inputClosed.record(event.sessionId, event.payload.incarnationId)
      this.parts.input.reportClosedInput(event.sessionId)
    } else if (event.event === 'focusInvalidated') {
      this.parts.focusTracker.invalidate(event.sessionId)
    } else if (event.event === 'exit') {
      const currentIncarnationId = this.parts.sessions.inventory.currentIncarnation(event.sessionId)
      this.parts.pendingSpawns.noteExit(event.sessionId, event.payload)
      const wslDistro = this.parts.sessions.wslDistros.get(event.sessionId)
      // Retain raced exits for pending spawns; only this adapter's published incarnation may clear state or notify.
      if (
        currentIncarnationId !== undefined &&
        event.payload.incarnationId !== currentIncarnationId
      ) {
        // A stale exit may still be a reboot's; the respawn that beat it re-reads its boot id.
        if (wslDistro) {
          this.parts.sessions.wslBootIdentity.noteStaleExit(
            event.sessionId,
            wslDistro,
            event.payload
          )
        }
        return
      }
      // Every bridge exit marks a possible stop; one its guest shell reported needs only the settle.
      if (wslDistro) {
        this.parts.sessions.wslBootIdentity.noteExit(wslDistro, event.payload)
      }
      // A terminate never exits 0 (awin: -1 per bridge pane; `exit`/`exit 0` gave 0): a clean exit is
      // the user's own, so it closes at once, without the settle wait or classification.
      if (wslDistro && event.payload.code !== 0 && isProvenProcessExit(event.payload.code)) {
        const exitAt = performance.now()
        void this.parts.exits.finishWslBridgeExit(event.sessionId, event.payload, wslDistro, exitAt)
        return
      }
      this.parts.exits.finishObservedExit(event.sessionId, event.payload)
    }
  }
}
