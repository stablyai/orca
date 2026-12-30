export type GitCommonScan = {
  full: boolean
  /** A regular reconciliation sweep, which may be spread over several ticks. */
  sliceable: boolean
  cursor: number | undefined
}

export function decideGitCommonScan(facts: {
  poked: boolean
  continuingSlice: boolean
  forceFullScan: boolean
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
    return { full, sliceable: false, cursor: undefined }
  }
  if (poked) {
    return { full, sliceable: false, cursor: full ? undefined : facts.pokeSliceCursor }
  }
  const sliceable = full && !forceFullScan
  return { full, sliceable, cursor: sliceable ? facts.sweepSliceCursor : undefined }
}

export type TickAfterScan =
  | { kind: 'nothing' }
  | { kind: 'run-now'; forceFullScan: boolean }
  | { kind: 'retry'; forceFullScan: boolean; continueSweep: boolean }
  | { kind: 'schedule'; countDeferredTick: boolean }

export function decideTickAfterScan(facts: {
  failed: boolean
  poked: boolean
  scan: GitCommonScan
  /** A timed tick or reveal sweep that arrived during this scan. */
  deferred: { forceFullScan: boolean } | null
  sweepUnfinished: boolean
  nextTickStartsSweep: boolean
}): TickAfterScan {
  const { scan, deferred } = facts
  const deferredForce = deferred?.forceFullScan === true
  if (facts.failed) {
    const continueSweep = scan.sliceable && !deferredForce
    return {
      kind: 'retry',
      forceFullScan: !continueSweep && (scan.full || deferredForce),
      continueSweep
    }
  }
  if (deferredForce) {
    return { kind: 'run-now', forceFullScan: true }
  }
  if (!facts.poked) {
    return { kind: 'schedule', countDeferredTick: false }
  }
  if (!deferred) {
    return { kind: 'nothing' }
  }
  // The poke's gated check covers a gated timed tick; a due sweep still runs.
  return facts.sweepUnfinished || facts.nextTickStartsSweep
    ? { kind: 'run-now', forceFullScan: false }
    : { kind: 'schedule', countDeferredTick: true }
}
