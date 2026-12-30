export type GitCommonScan = {
  full: boolean
  /** Part of the regular sweep, which a large catalog spreads over several ticks. */
  timed: boolean
  cursor: number | undefined
}

export function decideGitCommonScan(facts: {
  poked: boolean
  continuingSlice: boolean
  forceFullScan: boolean
  retry: boolean
  isReconciliation: boolean
  entryDirGateTrusted: boolean
  sweepDue: boolean
  sweepSliceCursor: number
  pokeSliceCursor: number
}): GitCommonScan {
  const { poked, forceFullScan, isReconciliation } = facts
  const full =
    facts.continuingSlice ||
    (isReconciliation && !facts.entryDirGateTrusted) ||
    forceFullScan ||
    (!poked && facts.sweepDue)
  if (!isReconciliation) {
    return { full, timed: false, cursor: undefined }
  }
  if (poked) {
    return { full, timed: false, cursor: full ? undefined : facts.pokeSliceCursor }
  }
  const timed = full && (!forceFullScan || facts.retry)
  return { full, timed, cursor: timed ? facts.sweepSliceCursor : undefined }
}

export type TickAfterScan =
  | { kind: 'keep-timer' }
  | { kind: 'run-now'; forceFullScan: boolean }
  | { kind: 'retry'; forceFullScan: boolean; timed: boolean }
  | { kind: 'schedule'; countDeferredTick: boolean }

export function decideTickAfterScan(facts: {
  failed: boolean
  poked: boolean
  scan: GitCommonScan
  /** A timed tick that came due during this scan. */
  deferred: { forceFullScan: boolean } | null
  timerSet: boolean
  sweepUnfinished: boolean
  nextTickSweeps: boolean
}): TickAfterScan {
  const { scan, deferred } = facts
  const deferredForce = deferred?.forceFullScan === true
  if (facts.failed) {
    const timed = scan.timed && !deferredForce
    return { kind: 'retry', forceFullScan: !timed && (scan.full || deferredForce), timed }
  }
  if (deferredForce && !(facts.poked && facts.timerSet)) {
    return { kind: 'run-now', forceFullScan: true }
  }
  if (!facts.poked) {
    return { kind: 'schedule', countDeferredTick: false }
  }
  if (!deferred || facts.timerSet) {
    return { kind: 'keep-timer' }
  }
  // The poke's gated check covers a gated timed tick; a due sweep still runs.
  return facts.sweepUnfinished || facts.nextTickSweeps
    ? { kind: 'run-now', forceFullScan: false }
    : { kind: 'schedule', countDeferredTick: true }
}
