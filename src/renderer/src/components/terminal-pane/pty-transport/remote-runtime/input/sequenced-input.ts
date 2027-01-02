import type { RemoteRuntimeMultiplexedTerminal } from '@/runtime/hosted-terminals/streams/remote-terminal-stream-contracts'
import { iterateTerminalInputChunks } from '#shared/terminal/input/terminal-input'
import type { TerminalInputAckKind } from '#shared/terminal/stream/terminal-stream-protocol'
import type { IpcPtyTransportOptions } from '../../pty-transport-types'
import type { BoundTerminal } from '../attachment/bound-terminal'
import type { StreamLink } from '../attachment/stream-link'
import {
  createRemoteRuntimeInputJournal,
  type RemoteRuntimeInputSegment
} from '#shared/terminal/input/terminal-input-journal'
import type { UnconfirmedSends } from './unconfirmed-sends'

/** Input to a host that confirms each write by number. It is kept until then, so after an outage it goes out again in order and arrives once. */
export class SequencedInput {
  private readonly journal = createRemoteRuntimeInputJournal({
    currentStream: () => this.resendTarget(),
    // Why: a refusal that never clears would drop every keystroke behind a connected-looking pane.
    onRefusalsPersist: () => this.onWriteUnavailable(),
    onHostReplaced: (droppedInput) => {
      if (this.unconfirmedSends.takePossiblyLost() || droppedInput) {
        this.reportLostToReplacement()
      }
    }
  })

  constructor(
    private readonly opts: Pick<IpcPtyTransportOptions, 'onTypingDiscardedAtReplacement'>,
    private readonly bound: Pick<
      BoundTerminal,
      'handle' | 'connected' | 'ended' | 'destroyed' | 'endpoint'
    >,
    private readonly streamLink: Pick<StreamLink, 'current'>,
    private readonly unconfirmedSends: Pick<UnconfirmedSends, 'takePossiblyLost'>,
    private readonly isBlocked: () => boolean,
    private readonly onWriteUnavailable: () => void
  ) {}

  get sessionId(): string {
    return this.journal.sessionId
  }

  get hasUnacknowledged(): boolean {
    return this.journal.hasUnacknowledgedInput()
  }

  send(
    stream: RemoteRuntimeMultiplexedTerminal,
    handle: string,
    segments: readonly RemoteRuntimeInputSegment[]
  ): void {
    this.journal.send(stream, this.bound.endpoint(handle), segments)
  }

  sendTyping(stream: RemoteRuntimeMultiplexedTerminal, handle: string, text: string): void {
    this.send(stream, handle, typedSegments(text))
  }

  // Why: accepted keys (Ctrl+C, Escape, paste) share the typing sequence, so an outage replays them in place.
  sendAccepted(
    stream: RemoteRuntimeMultiplexedTerminal,
    handle: string,
    pendingTyping: string,
    text: string,
    signal: AbortSignal | undefined
  ): Promise<boolean> {
    const endpoint = this.bound.endpoint(handle)
    // Why its own sequences: aborting the caller's bytes must not cancel typing batched ahead of them.
    this.journal.send(stream, endpoint, typedSegments(pendingTyping))
    const seqs = this.journal.send(stream, endpoint, typedSegments(text))
    const acknowledged = seqs.map((seq) => this.journal.whenAcknowledged(seq))
    signal?.addEventListener('abort', () => seqs.forEach((seq) => this.journal.cancel(seq)), {
      once: true
    })
    return Promise.all(acknowledged).then((results) => results.every(Boolean))
  }

  acknowledge(appliedSeq: number, kind: TerminalInputAckKind): void {
    this.journal.acknowledge(appliedSeq, kind)
  }

  // Why: a host that acks input dedupes by sequence, so resending what it may already have is safe.
  resume(stream: RemoteRuntimeMultiplexedTerminal, handle: string): void {
    if (stream.acknowledgesInput()) {
      this.journal.resume(stream, this.bound.endpoint(handle))
    } else {
      // Why: without acks, delivery of earlier bytes is unknown; replaying could run them twice.
      this.journal.discard()
    }
    // Any replacement is reported by now; a later one must not count input meant for this terminal.
    this.unconfirmedSends.takePossiblyLost()
  }

  discard(): void {
    this.journal.discard()
  }

  // Sent to the old terminal but never confirmed, so it may be lost; the new one must not get it.
  discardAtReplacement(): void {
    const mayBeLost =
      this.unconfirmedSends.takePossiblyLost() || this.journal.hasUnacknowledgedInput()
    this.journal.discard()
    if (mayBeLost) {
      this.reportLostToReplacement()
    }
  }

  reportLostToReplacement(): void {
    if (!this.bound.destroyed) {
      this.opts.onTypingDiscardedAtReplacement?.()
    }
  }

  private resendTarget() {
    const { handle } = this.bound
    if (
      this.bound.destroyed ||
      this.bound.ended ||
      !this.bound.connected ||
      !handle ||
      this.isBlocked()
    ) {
      return null
    }
    const stream = this.streamLink.current(handle)
    return stream?.acknowledgesInput() ? { stream, endpoint: this.bound.endpoint(handle) } : null
  }
}

function typedSegments(text: string): RemoteRuntimeInputSegment[] {
  return Array.from(iterateTerminalInputChunks(text), (chunk) => ({
    text: chunk,
    queryReply: false
  }))
}
