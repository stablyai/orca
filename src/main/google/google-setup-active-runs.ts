import { googleSetupRunActive, type GoogleSetupRun } from '../../shared/google/google-setup-run'

type Runs = Record<string, GoogleSetupRun>

const EMPTY_RUNS: readonly GoogleSetupRun[] = []

function activeIn(runs: Runs): readonly GoogleSetupRun[] {
  let active: GoogleSetupRun[] | undefined
  for (const botId in runs) {
    if (Object.hasOwn(runs, botId) && googleSetupRunActive(runs[botId])) {
      ;(active ??= []).push(runs[botId])
    }
  }
  return active ?? EMPTY_RUNS
}

/** Caches active Google setup runs across immutable `Runs` snapshots (including pending/in-flight
 *  writes) so hot browser checks run in O(1) with zero allocations once loaded. */
export class GoogleSetupActiveRuns {
  private readonly bySnapshot = new WeakMap<Runs, readonly GoogleSetupRun[]>()
  private currentRef: Runs | null = null
  private durableRef: Runs | undefined
  private writingRef: Runs | undefined
  private cached: readonly GoogleSetupRun[] = EMPTY_RUNS

  private of(runs: Runs): readonly GoogleSetupRun[] {
    let active = this.bySnapshot.get(runs)
    if (!active) {
      active = activeIn(runs)
      this.bySnapshot.set(runs, active)
    }
    return active
  }

  list(
    runs: Runs | null,
    durable: Runs | undefined,
    writing: Runs | undefined
  ): readonly GoogleSetupRun[] {
    if (!runs) {
      return EMPTY_RUNS
    }
    if (runs === this.currentRef && durable === this.durableRef && writing === this.writingRef) {
      return this.cached
    }
    this.currentRef = runs
    this.durableRef = durable
    this.writingRef = writing
    const saved = this.of(durable ?? runs)
    const inFlight =
      writing && writing !== runs && writing !== durable ? this.of(writing) : EMPTY_RUNS
    const current = durable && durable !== runs ? this.of(runs) : EMPTY_RUNS
    const nonEmpty =
      (saved.length > 0 ? 1 : 0) + (inFlight.length > 0 ? 1 : 0) + (current.length > 0 ? 1 : 0)
    if (nonEmpty === 0) {
      this.cached = EMPTY_RUNS
    } else if (nonEmpty === 1) {
      this.cached = saved.length ? saved : inFlight.length ? inFlight : current
    } else {
      this.cached = [...saved, ...inFlight, ...current]
    }
    return this.cached
  }
}
