import type { AgentJournalCursor } from '../../../shared/agent-session/journal/agent-session-journal-identity'
import type {
  JournalQueueReopenCause,
  JournalReopenFloor
} from './queued-messages/queued-message-pause-marks'

const SLOTS = ['restart', 'held', 'lost'] as const
type Slot = (typeof SLOTS)[number]

/**
 * This handle's fallback reopen boundaries, held only until their queue-reopen marks commit. It
 * is not the physical opening cursor: that one never changes, while these floors are usually
 * null. A restart, a close and a lost conversation each keep their own floor, so no write retires
 * another's; all always belong to one epoch, the newest one a floor was set for.
 */
export class SqlJournalReopenMarks {
  private restart: AgentJournalCursor | null = null
  private held: AgentJournalCursor | null = null
  private lost: AgentJournalCursor | null = null

  /** The floors together; `held` is the part a restart release never lifts. */
  floor = (): JournalReopenFloor | null => {
    const { restart, held, lost } = this
    const standing = restart ?? held ?? lost
    if (!standing) {
      return null
    }
    return {
      epoch: standing.epoch,
      sequence: Math.max(restart?.sequence ?? 0, held?.sequence ?? 0),
      ...(held ? { held: held.sequence } : {}),
      ...(lost ? { lost: lost.sequence } : {})
    }
  }

  /** Protect admitted cards even when reading the boundary for a durable mark fails. */
  retainRestart(cursor: AgentJournalCursor): void {
    if (this.restart?.epoch !== cursor.epoch || this.restart.sequence <= cursor.sequence) {
      this.set('restart', { epoch: cursor.epoch, sequence: cursor.sequence + 1 })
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
    for (const slot of SLOTS) {
      if (this[slot]?.epoch !== epoch) {
        this[slot] = null
      }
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
    const slot = cause === 'restart' ? 'restart' : cause === 'lost-conversation' ? 'lost' : 'held'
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

  /** A floor for another epoch replaces the other slots too: that epoch's cards are gone. */
  private set(slot: Slot, floor: AgentJournalCursor): void {
    this.keepEpoch(floor.epoch)
    this[slot] = floor
  }
}
