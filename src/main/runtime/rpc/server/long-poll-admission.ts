import type { WebSocket } from 'ws'
import {
  AGENT_WAIT_LONG_POLL_CAP,
  LONG_POLLS_PER_CONNECTION_CAP,
  type RuntimeLongPollClass
} from './runtime-rpc-long-poll'

/** A paired socket, or a local connection's ID. */
type LongPollConnection = WebSocket | string

/** Bounds agent waits, and what one local or paired connection holds. */
export class LongPollAdmission {
  private agentWaits = 0
  private readonly heldByConnection = new Map<LongPollConnection, number>()

  admit(longPoll: RuntimeLongPollClass | null, connection?: LongPollConnection): string | null {
    if (longPoll === 'agent-wait') {
      if (this.agentWaits >= AGENT_WAIT_LONG_POLL_CAP) {
        return 'agent.wait capacity reached; retry with backoff'
      }
      this.agentWaits += 1
    } else if (longPoll && connection) {
      const held = this.heldByConnection.get(connection) ?? 0
      // Waiting for results must leave room to start the next worker on this connection.
      const limit =
        longPoll === 'worker-result'
          ? LONG_POLLS_PER_CONNECTION_CAP - 1
          : LONG_POLLS_PER_CONNECTION_CAP
      if (held >= limit) {
        return 'long-poll capacity reached; retry with backoff'
      }
      this.heldByConnection.set(connection, held + 1)
    }
    return null
  }

  release(longPoll: RuntimeLongPollClass | null, connection?: LongPollConnection): void {
    if (longPoll === 'agent-wait') {
      this.agentWaits -= 1
    } else if (longPoll && connection) {
      const held = (this.heldByConnection.get(connection) ?? 1) - 1
      if (held > 0) {
        this.heldByConnection.set(connection, held)
      } else {
        this.heldByConnection.delete(connection)
      }
    }
  }
}
