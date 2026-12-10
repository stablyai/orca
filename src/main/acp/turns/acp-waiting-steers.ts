import type { AcpInFlightTurn } from './acp-structured-turn-settlement'

/** Steers sent behind the active prompt, oldest first. Membership is a set, so routing each answer
 *  stays O(1) however many wait. */
export class AcpWaitingSteers {
  readonly list: AcpInFlightTurn[] = []
  private readonly members = new Set<AcpInFlightTurn>()

  /** `emptied`: no steer waits any longer, however the last one left. */
  constructor(private readonly emptied: () => void = () => {}) {}

  get newest(): AcpInFlightTurn | undefined {
    return this.list.at(-1)
  }

  /** A steer waits, and the newest one's answer has not come. */
  get newestUnanswered(): boolean {
    const { newest } = this
    return newest !== undefined && !newest.settled
  }

  has(entry: AcpInFlightTurn): boolean {
    return this.members.has(entry)
  }

  add(entry: AcpInFlightTurn): void {
    this.list.push(entry)
    this.members.add(entry)
  }

  remove(entry: AcpInFlightTurn): void {
    if (this.members.delete(entry)) {
      this.list.splice(this.list.indexOf(entry), 1)
      if (this.list.length === 0) {
        this.emptied()
      }
    }
  }

  /** Empties the list, returning what it held. */
  take(): AcpInFlightTurn[] {
    this.members.clear()
    this.emptied()
    return this.list.splice(0)
  }
}
