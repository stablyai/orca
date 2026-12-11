import type { AgentJournalCursor } from '../../../shared/agent-session/journal/agent-session-journal-identity'
import type {
  JournalQueueReopenCause,
  JournalReopenFloor
} from './queued-messages/queued-message-pause-marks'

/**
 * This handle's fallback reopen boundaries, held only until their queue-reopen marks commit. It
 * is not the physical opening cursor: that one never changes, while these floors are usually
 * null. A restart floor and a close floor stand apart, so neither write retires the other.
 */
export class SqlJournalReopenMarks {
  private restart: AgentJournalCursor | null = null
  private held: AgentJournalCursor | null = null

  /** Both floors as one boundary; `held` is the close part, which a restart release never lifts. */
  floor = (): JournalReopenFloor | null => {
    const held = this.held
    const restart = this.restart
    if (!held || (restart && restart.epoch !== held.epoch)) {
      return restart && { ...restart }
    }
    return {
      epoch: held.epoch,
      sequence: Math.max(held.sequence, restart?.sequence ?? 0),
      held: held.sequence
    }
  }

  /** Open recovery's restart floor. */
  adopt(floor: AgentJournalCursor | null): void {
    this.restart = floor && { ...floor }
  }

  /**
   * As on the in-memory journal, the floor stands while the mark is written, so a failed write
   * keeps a conservative boundary and throws. A committed mark at or past it retires the floor.
   */
  async mark(
    owed: () => Promise<{ awaits: boolean; epoch: string; since: number }>,
    write: () => Promise<number | null>,
    since: number | undefined,
    cause: JournalQueueReopenCause
  ): Promise<void> {
    const answer = await owed()
    if (!answer.awaits) {
      return
    }
    const floor = { epoch: answer.epoch, sequence: since ?? answer.since }
    const slot = cause === 'restart' ? 'restart' : 'held'
    this[slot] = floor
    const written = await write()
    if (this[slot] === floor && (written === null || written >= floor.sequence)) {
      this[slot] = null
    }
  }
}
