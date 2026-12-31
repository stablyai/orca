import type { RemoteRuntimeMultiplexedTerminalState } from '../remote-terminal-stream-state'
import type { TerminalMultiplexEvent } from './remote-terminal-multiplex-event'

type Stream = RemoteRuntimeMultiplexedTerminalState

/** Older relays renumber the stream ids of a host's events, so an id is learned from the
 *  `subscribed` event naming its terminal: an end must never reach another pane. */
export class TerminalEventStreamIds {
  private readonly learned = new Map<number, Stream>()
  private readonly idsByStream = new Map<Stream, Set<number>>()
  private readonly streamsByTerminal = new Map<string, Set<Stream>>()

  track(stream: Stream): void {
    const sameTerminal = this.streamsByTerminal.get(stream.terminal) ?? new Set<Stream>()
    sameTerminal.add(stream)
    this.streamsByTerminal.set(stream.terminal, sameTerminal)
  }

  forget(stream: Stream): void {
    const sameTerminal = this.streamsByTerminal.get(stream.terminal)
    sameTerminal?.delete(stream)
    if (!sameTerminal?.size) {
      this.streamsByTerminal.delete(stream.terminal)
    }
    const ids = this.idsByStream.get(stream)
    if (ids) {
      for (const id of ids) {
        this.learned.delete(id)
      }
      this.idsByStream.delete(stream)
    }
  }

  clear(): void {
    this.learned.clear()
    this.idsByStream.clear()
    this.streamsByTerminal.clear()
  }

  find(
    event: TerminalMultiplexEvent,
    id: number,
    streams: ReadonlyMap<number, Stream>
  ): Stream | undefined {
    const own = streams.get(id)
    if (event.type === 'subscribed') {
      const named = own?.terminal === event.terminal ? own : this.firstUnlearned(event.terminal)
      const subscribed = named ?? own
      if (subscribed) {
        const previous = this.learned.get(id)
        if (previous && previous !== subscribed) {
          const ids = this.idsByStream.get(previous)
          ids?.delete(id)
          if (!ids?.size) {
            this.idsByStream.delete(previous)
          }
        }
        const ids = this.idsByStream.get(subscribed) ?? new Set<number>()
        ids.add(id)
        this.idsByStream.set(subscribed, ids)
        this.learned.set(id, subscribed)
      }
      return subscribed
    }
    const learned = this.learned.get(id)
    if (learned && streams.get(learned.streamId) === learned) {
      return learned
    }
    return own && !this.idsByStream.has(own) ? own : undefined
  }

  private firstUnlearned(terminal: unknown): Stream | undefined {
    if (typeof terminal !== 'string') {
      return undefined
    }
    for (const stream of this.streamsByTerminal.get(terminal) ?? []) {
      if (!this.idsByStream.has(stream)) {
        return stream
      }
    }
    return undefined
  }
}
