import { isFootprintSampleFresh, type FootprintSample } from './darwin-process-footprint'

const BASIS_RECOVERY_MS = 30_000
let footprintBasis = true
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
): ReadonlyMap<number, number> | undefined {
  if (
    !sample ||
    !isFootprintSampleFresh(sample) ||
    !coversAccountedPids(sample.footprints, accountedPids)
  ) {
    footprintBasis = false
    firstHealthyCapture = undefined
    return undefined
  }
  if (!footprintBasis) {
    // Recovery is measured across observed captures. An incomplete sample starts it over.
    firstHealthyCapture ??= sample.capturedAtMono
    footprintBasis = sample.capturedAtMono - firstHealthyCapture >= BASIS_RECOVERY_MS
  }
  return footprintBasis ? sample.footprints : undefined
}
