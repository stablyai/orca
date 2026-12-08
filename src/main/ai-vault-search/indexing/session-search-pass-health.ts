import type { SessionSearchDegradedRoot } from '../discovery/session-search-degraded-roots'
import type { SessionSearchStateCounts } from '../storage/session-search-store-types'
import type { SessionSearchPassResult } from './session-search-pass'

export class SessionSearchPassHealth {
  /** Health evidence only; deletion still needs an enumeration from the current pass. */
  private coveredOrcaJournal: string | null = null
  private storeEpoch = 0
  private lastCounts: SessionSearchStateCounts | null = null

  constructor(
    private readonly stateCounts: () => SessionSearchStateCounts,
    private readonly onError: (error: unknown) => void
  ) {}

  get cachedCounts(): SessionSearchStateCounts | null {
    return this.lastCounts
  }

  readCounts(freshOnly = false): SessionSearchStateCounts | null {
    try {
      const counts = this.stateCounts()
      this.lastCounts = counts
      return counts
    } catch (error) {
      this.onError(error)
      return freshOnly ? null : this.lastCounts
    }
  }

  invalidateStore(): void {
    this.clearCoverage()
    this.storeEpoch++
  }

  clearCoverage(): void {
    this.coveredOrcaJournal = null
  }

  begin(full: boolean): number {
    if (full) {
      this.clearCoverage()
    }
    return this.storeEpoch
  }

  finish(
    result: SessionSearchPassResult,
    full: boolean,
    signal: AbortSignal,
    storeEpoch: number
  ): SessionSearchDegradedRoot[] {
    const journal = result.orcaJournal
    const canUseCoverage =
      journal !== null &&
      !signal.aborted &&
      !result.outOfTime &&
      result.left === 0 &&
      (full
        ? journal.enumerated && result.degradedRoots.length === 0
        : this.coveredOrcaJournal === journal.path)
    const counts = canUseCoverage && storeEpoch === this.storeEpoch ? this.readCounts(true) : null
    this.coveredOrcaJournal =
      storeEpoch === this.storeEpoch && counts?.due === 0 && counts.failed === 0
        ? (journal?.path ?? null)
        : null
    const omission = this.coveredOrcaJournal !== null ? journal?.limitedOmissionRoot : undefined
    return omission === undefined
      ? result.degradedRoots
      : result.degradedRoots.filter(({ root }) => root !== omission)
  }
}
