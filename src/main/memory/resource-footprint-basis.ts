import { isFootprintSampleFresh, type FootprintSample } from './darwin-process-footprint'

const BASIS_SETTLE_MS = 30_000
let footprintBasis: boolean | undefined
let firstMissAt: number | undefined
let firstHealthyCapture: number | undefined

function coversAccountedPids(
  footprints: ReadonlyMap<number, number>,
  pids: ReadonlySet<number>
): boolean {
  for (const pid of pids) {
    if (!footprints.has(pid)) {
      return false
    }
  }
  return true
}

export function selectResourceFootprints(
  sample: FootprintSample | null,
  accountedPids: ReadonlySet<number>
): { footprints?: ReadonlyMap<number, number>; recordHistory: boolean } {
  if (
    !sample ||
    !isFootprintSampleFresh(sample) ||
    !coversAccountedPids(sample.footprints, accountedPids)
  ) {
    firstHealthyCapture = undefined
    if (footprintBasis) {
      // Wall time can invalidate a capture, but only elapsed monotonic time settles the loss.
      const now = performance.now()
      firstMissAt ??= now
      if (now - firstMissAt < BASIS_SETTLE_MS) {
        return { recordHistory: false }
      }
    }
    return { recordHistory: true }
  }
  firstMissAt = undefined
  if (footprintBasis === false) {
    // Recovery is measured across observed captures. An incomplete sample starts it over.
    firstHealthyCapture ??= sample.capturedAtMono
    if (sample.capturedAtMono - firstHealthyCapture < BASIS_SETTLE_MS) {
      return { recordHistory: true }
    }
  }
  return { footprints: sample.footprints, recordHistory: true }
}

export function recordResourceHistoryBasis(usesFootprint: boolean): void {
  footprintBasis = usesFootprint
}
