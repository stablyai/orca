import type { WebSocket } from 'ws'
import {
  AGENT_WAIT_LONG_POLL_CAP,
  LONG_POLLS_PER_CONNECTION_CAP,
  type RuntimeLongPollClass
} from './runtime-rpc-long-poll'

/** Bounds agent waits, and what one paired connection holds. Other local polls are bounded by their sockets. */
export class LongPollAdmission {
  private agentWaits = 0
  private readonly heldByConnection = new WeakMap<WebSocket, number>()

  admit(longPoll: RuntimeLongPollClass | null, connection?: WebSocket): string | null {
    if (longPoll === 'agent-wait') {
      if (this.agentWaits >= AGENT_WAIT_LONG_POLL_CAP) {
        return 'agent.wait capacity reached; retry with backoff'
      }
      this.agentWaits += 1
    } else if (longPoll && connection) {
      const held = this.heldByConnection.get(connection) ?? 0
      if (held >= LONG_POLLS_PER_CONNECTION_CAP) {
        return 'long-poll capacity reached; retry with backoff'
      }
      this.heldByConnection.set(connection, held + 1)
    }
    return null
  }

  release(longPoll: RuntimeLongPollClass | null, connection?: WebSocket): void {
    if (longPoll === 'agent-wait') {
      this.agentWaits -= 1
    } else if (longPoll && connection) {
      this.heldByConnection.set(connection, (this.heldByConnection.get(connection) ?? 1) - 1)
    }
  }
}
