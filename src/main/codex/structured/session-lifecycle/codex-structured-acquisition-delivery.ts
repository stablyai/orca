import type { CodexAcquisitionAttempt, CodexSession } from './codex-structured-session-state'

/** Buffers pre-publication events and drops events from superseded children. */
export const deliverCodexAcquisitionEvent =
  (sessions: Map<string, CodexSession>) =>
  (
    acquisition: CodexAcquisitionAttempt['window'],
    sessionId: string,
    event: () => unknown,
    retainedBytes?: number
  ): void => {
    if (acquisition.buffer(event, retainedBytes)) {
      return
    }
    if (sessions.get(sessionId)?.connection === acquisition.connection) {
      event()
    } else if (acquisition.isOverflowed) {
      // Overflow fails acquisition; close the child so callers can retry. A kept run rebuilt from
      // Codex goes on as it was instead, for the next open: closing it would stop its work.
      const relay = acquisition.connection?.relay
      void (relay?.rebuilt === true && relay.keep ? relay.keep() : acquisition.connection?.close())
    }
  }
