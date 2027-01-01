import {
  getDaemonExitClassification,
  takeLastDaemonExit,
  type DaemonExitClassification
} from '../../launch/daemon-exit-record'
import { retireAttributedIncumbents, type DaemonDeathTracker } from './daemon-death-tracker'
import {
  exitMatchForIncarnation,
  sameObservedIncarnation,
  type ObservedIncarnation
} from './daemon-incarnation-match'
import { markIncarnationProvenStopped } from './daemon-incarnation-order'

/** The daemon in use when a replacement starts; `incarnation` is null if none was known. */
export class ActiveIncumbent {
  private readonly exitMatch: ReturnType<typeof exitMatchForIncarnation> | null

  constructor(
    private readonly tracker: DaemonDeathTracker,
    readonly incarnation: ObservedIncarnation | null,
    /** Everything that named a running daemon before the call, the active one included. */
    readonly candidates: readonly (ObservedIncarnation | null)[]
  ) {
    this.exitMatch = incarnation ? exitMatchForIncarnation(incarnation) : null
  }

  is(other: ObservedIncarnation | null): boolean {
    return (
      this.incarnation !== null &&
      other !== null &&
      sameObservedIncarnation(this.incarnation, other)
    )
  }

  exitKind(): DaemonExitClassification {
    return this.exitMatch ? getDaemonExitClassification(this.exitMatch) : 'unknown'
  }

  isUnretired(): boolean {
    return (
      this.incarnation !== null &&
      (!this.incarnation.key || !this.tracker.retiredKeys.has(this.incarnation.key))
    )
  }

  isConfirmedCrashed(): boolean {
    return (
      this.isUnretired() &&
      (this.tracker.pending.some((item) => this.is(item)) || this.exitKind() === 'abnormal')
    )
  }

  /** Uses up the exit record, so that it can't explain a later death. */
  consumeExit(): void {
    if (
      this.exitMatch &&
      takeLastDaemonExit(undefined, this.exitMatch) !== null &&
      this.incarnation
    ) {
      markIncarnationProvenStopped(this.tracker, this.incarnation)
    }
  }

  retireWithCandidates(): void {
    retireAttributedIncumbents(this.tracker, this.candidates)
  }
}
