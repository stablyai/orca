import type { AgentJournalCursor } from '../../../shared/agent-session/journal/agent-session-journal-identity'
import type {
  JournalQueueReopenCause,
  JournalReopenFloor
} from './queued-messages/queued-message-pause-marks'

type Slot = 'restart' | 'held'

/**
 * This handle's fallback reopen boundaries, held only until their queue-reopen marks commit. It
 * is not the physical opening cursor: that one never changes, while these floors are usually
 * null. A restart floor and a close floor stand apart, so neither write retires the other; both
 * always belong to one epoch, the newest one a floor was set for.
 */
export class SqlJournalReopenMarks {
  private restart: AgentJournalCursor | null = null
  private held: AgentJournalCursor | null = null

  /** Both floors as one boundary; `held` is the close part, which a restart release never lifts. */
  floor = (): JournalReopenFloor | null => {
    const { held, restart } = this
    if (!held) {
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
    this.restart = null
    if (floor) {
      this.set('restart', { ...floor })
    }
  }

  /**
   * A fork or epoch replacement that moves the chat to another physical epoch leaves no card these
   * floors could hold. A context replacement keeps the epoch and its cards, so their floors stand.
   */
  keepEpoch(epoch: string): void {
    if (this.restart?.epoch !== epoch) {
      this.restart = null
    }
    if (this.held?.epoch !== epoch) {
      this.held = null
    }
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
    const slot = cause === 'restart' ? 'restart' : 'held'
    const standing = this[slot]
    const sequence = since ?? answer.since
    // A later, smaller mark must not narrow a floor whose own mark has not committed.
    const floor = {
      epoch: answer.epoch,
      sequence: standing?.epoch === answer.epoch ? Math.max(standing.sequence, sequence) : sequence
    }
    this.set(slot, floor)
    const written = await write()
    if (this[slot] === floor && (written === null || written >= floor.sequence)) {
      this[slot] = null
    }
  }

  /** A floor for another epoch replaces the other slot too: that epoch's cards are gone. */
  private set(slot: Slot, floor: AgentJournalCursor): void {
    const other = slot === 'restart' ? 'held' : 'restart'
    if (this[other] && this[other].epoch !== floor.epoch) {
      this[other] = null
    }
    this[slot] = floor
  }
}
