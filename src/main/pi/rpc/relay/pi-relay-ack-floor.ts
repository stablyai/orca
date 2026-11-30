import type { ProviderRelayAckFloor } from '../../../provider-relay/relayed-provider-output'

/** Pi writes these fields first; a call's id and a message's role survive in the line's head. */
const TOOL_START = /^\{"type":"tool_execution_start","toolCallId":"([^"\\]+)"/
const TOOL_END = /^\{"type":"tool_execution_end","toolCallId":"([^"\\]+)"/
const MESSAGE_START = /^\{"type":"message_start","message":\{"role":"assistant"/
const MESSAGE_END = /^\{"type":"message_end"[,}]/
const RUN_END = /^\{"type":"agent_(?:end|settled)"[,}]/
const MAX_OPEN_CALLS = 256

/**
 * One attach's floor. Acks stay below the start of the streaming assistant message and of each
 * running call, so a reattach replays each from the line that names it (a message's creation time,
 * a call's input) and rewrites its row whole. Pi streams one message at a time.
 */
export class PiRelayAckFloor implements ProviderRelayAckFloor {
  /** Insertion order is seq order, so the first entry is the earliest. */
  private readonly calls = new Map<string, number>()
  private message: number | null = null
  /** The streaming message's end, handed on: its start is held until an ack covers this. */
  private messageEnd: number | null = null

  observe(seq: number, line: string): void {
    const started = TOOL_START.exec(line)?.[1]
    if (started !== undefined) {
      if (!this.calls.has(started) && this.calls.size < MAX_OPEN_CALLS) {
        this.calls.set(started, seq)
      }
      return
    }
    const ended = TOOL_END.exec(line)?.[1]
    if (ended !== undefined) {
      this.calls.delete(ended)
    } else if (MESSAGE_START.test(line)) {
      this.message = seq
      this.messageEnd = null
    } else if (MESSAGE_END.test(line)) {
      this.messageEnd ??= seq
    } else if (RUN_END.test(line)) {
      // A run's calls and messages all ended with it, reported or not.
      this.calls.clear()
      this.messageEnd ??= seq
    }
  }

  floor(through?: number): number | null {
    // An end handed on but not yet taken keeps its start: an ack short of it could lose the text.
    if (this.messageEnd !== null && (through === undefined || through >= this.messageEnd)) {
      this.message = null
      this.messageEnd = null
    }
    const call = this.calls.values().next().value
    return call === undefined
      ? this.message
      : this.message === null
        ? call
        : Math.min(call, this.message)
  }

  released(seq: number): void {
    for (const [id, start] of this.calls) {
      if (start <= seq) {
        this.calls.delete(id)
      }
    }
    if (this.message !== null && this.message <= seq) {
      this.message = null
      this.messageEnd = null
    }
  }
}
