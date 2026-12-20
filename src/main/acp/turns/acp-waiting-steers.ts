import type { AcpInFlightTurn } from './acp-structured-turn-settlement'
import type { AcpFlightSteers, AcpTurnFlightContext } from './acp-turn-flight-context'

type AcpWaitingSteersReadPoint = {
  readonly reached: boolean
  readonly readShown: boolean
  cleared(): void
}

/** Steers sent behind the active prompt, oldest first. Membership is a set, so routing each answer
 *  stays O(1) however many wait. */
export class AcpWaitingSteers {
  readonly list: AcpInFlightTurn[] = []
  private readonly members = new Set<AcpInFlightTurn>()
  private readAtStop = false

  /** `point` is told when no steer waits any longer, however the last one left. */
  constructor(private readonly point: AcpWaitingSteersReadPoint) {}

  /** The agent had read the steers waiting when Stop came, though they are not released yet.
   *  Output after a Stop does not count. */
  get read(): boolean {
    return this.readAtStop
  }

  get newest(): AcpInFlightTurn | undefined {
    return this.list.at(-1)
  }

  /** A steer waits, and the newest one's answer has not come. */
  get newestUnanswered(): boolean {
    const { newest } = this
    return newest !== undefined && !newest.settled
  }

  /** Where the agent answers the active prompt only with its steers, its output after reading them
   *  ends it; its own late answer then changes nothing. */
  readAnswer(
    ctx: AcpTurnFlightContext,
    { active, cancelPromoted }: Omit<AcpFlightSteers, 'waiting'>
  ): AcpInFlightTurn['settled'] {
    const ends =
      ctx.deps.dialect?.steerReadEndsPrompt === true &&
      this.list.length > 0 &&
      this.point.readShown &&
      active !== null &&
      cancelPromoted === null &&
      ctx.stopCancel() === null &&
      !ctx.steerCancel.isCancelled(active.send)
    return ends ? { ok: true, result: { stopReason: 'end_turn' } } : undefined
  }

  stopped(): void {
    this.readAtStop = this.point.reached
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
        this.point.cleared()
      }
    }
  }

  /** Empties the list, returning what it held. */
  take(): AcpInFlightTurn[] {
    this.members.clear()
    this.point.cleared()
    return this.list.splice(0)
  }
}
