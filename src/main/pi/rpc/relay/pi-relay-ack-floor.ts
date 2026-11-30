import type { ProviderRelayAckFloor } from '../../../provider-relay/relayed-provider-output'

/** Pi writes these fields first; a call's id survives in the line's head. */
const TOOL_START = /^\{"type":"tool_execution_start","toolCallId":"([^"\\]+)"/
const TOOL_END = /^\{"type":"tool_execution_end","toolCallId":"([^"\\]+)"/
const RUN_END = /^\{"type":"agent_(?:end|settled)"[,}]/
const MAX_OPEN_CALLS = 256

/**
 * One attach's floor. Acks stay below each running call's start, so a reattach replays the call
 * from the line that carries its input. A message holds nothing: each of Pi's message updates
 * carries the message so far, so a replay that starts inside one rewrites its row whole.
 */
export class PiRelayAckFloor implements ProviderRelayAckFloor {
  /** Insertion order is seq order, so the first entry is the earliest. */
  private readonly calls = new Map<string, number>()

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
    } else if (RUN_END.test(line)) {
      // A run's calls all ended with it, reported or not.
      this.calls.clear()
    }
  }

  floor(): number | null {
    return this.calls.values().next().value ?? null
  }

  released(seq: number): void {
    for (const [id, start] of this.calls) {
      if (start <= seq) {
        this.calls.delete(id)
      }
    }
  }
}
