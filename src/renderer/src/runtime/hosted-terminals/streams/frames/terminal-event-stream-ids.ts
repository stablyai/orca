import type { RemoteRuntimeMultiplexedTerminalState } from '../remote-terminal-stream-state'
import type { TerminalMultiplexEvent } from './remote-terminal-multiplex-event'

type Stream = RemoteRuntimeMultiplexedTerminalState

/** Older relays renumber the stream ids of a host's events, so an id is learned from the
 *  `subscribed` event naming its terminal: an end must never reach another pane. */
export class TerminalEventStreamIds {
  private readonly learned = new Map<number, Stream>()

  find(
    event: TerminalMultiplexEvent,
    id: number,
    streams: ReadonlyMap<number, Stream>
  ): Stream | undefined {
    const own = streams.get(id)
    if (event.type === 'subscribed') {
      for (const [learnedId, stream] of this.learned) {
        if (streams.get(stream.streamId) !== stream) {
          this.learned.delete(learnedId)
        }
      }
      const named =
        own?.terminal === event.terminal
          ? own
          : [...streams.values()].find(
              (stream) => stream.terminal === event.terminal && !this.isLearned(stream)
            )
      const subscribed = named ?? own
      if (subscribed) {
        this.learned.set(id, subscribed)
      }
      return subscribed
    }
    const learned = this.learned.get(id)
    if (learned && streams.get(learned.streamId) === learned) {
      return learned
    }
    return own && !this.isLearned(own) ? own : undefined
  }

  private isLearned(stream: Stream): boolean {
    return [...this.learned.values()].includes(stream)
  }
}
