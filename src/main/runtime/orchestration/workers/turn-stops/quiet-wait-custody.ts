import type { OrchestrationDb } from '../../db/orchestration-db'
import { recordedBackgroundWait } from './chat-worker-background-fallback'
import type { BackgroundWaitCustody } from './restart-worker-stop-report'

// Bounds the wait for the restart sweep, should it never report back.
const STARTUP_CUSTODY_MAX_MS = 10 * 60_000

/** Until the restart sweep has armed every recorded wait (`settled`), no quiet-wait notice goes
 *  out: one for a chat a person decides is left to them first. A sweep that stops partway
 *  (`stopped`) frees only the waits whose offer state it marked (`mark`). Past 10 minutes after
 *  startup every notice is free: a worker silent that long should reach its coordinator, even in
 *  the one case it may be a chat a person is deciding. */
export class QuietWaitCustody implements BackgroundWaitCustody {
  private settledAt: number | null = null
  private sweepStopped = false
  private readonly deadline = Date.now() + STARTUP_CUSTODY_MAX_MS
  private readonly known = new Set<string>()

  constructor(
    private readonly notices: {
      /** The restart left this chat's cut to a person: no notice speaks for its wait. */
      leaveToPerson: (dispatchId: string, since: number) => void
      /** Notices held for custody that `free` now lets go are looked at again at once. */
      release: (free: (dispatchIds: Iterable<string>) => boolean) => void
    }
  ) {}

  readonly mark = (db: OrchestrationDb, personDecides: ReadonlyMap<string, boolean>): void => {
    for (const [dispatchId, decides] of personDecides) {
      const recorded = decides ? recordedBackgroundWait(db, dispatchId) : null
      if (recorded) {
        this.notices.leaveToPerson(dispatchId, recorded.since)
      }
    }
    // Known only once every mark is in: a mark that throws leaves them all to the bound.
    for (const dispatchId of personDecides.keys()) {
      this.known.add(dispatchId)
    }
  }

  readonly settled = (): void => {
    this.settledAt ??= Date.now()
    this.notices.release(() => true)
  }

  readonly stopped = (): void => {
    this.sweepStopped = true
    this.notices.release((dispatchIds) => this.knownAll(dispatchIds))
  }

  /** How long notices for these Dispatches still wait on the sweep; 0 when they may go out. */
  waitFor(dispatchIds: Iterable<string>): number {
    return this.settledAt !== null || this.knownAll(dispatchIds)
      ? 0
      : Math.max(0, this.deadline - Date.now())
  }

  private knownAll(dispatchIds: Iterable<string>): boolean {
    return this.sweepStopped && [...dispatchIds].every((dispatchId) => this.known.has(dispatchId))
  }
}
