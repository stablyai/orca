import { isFootprintSampleFresh, type FootprintSample } from './darwin-process-footprint'
import { hasProcessFootprintCoverage, type ProcRow } from './process-index'

const BASIS_RECOVERY_MS = 30_000
let footprintBasis = true
let firstHealthyCapture: number | undefined

type ProcessTree = { rows: readonly ProcRow[] }

export function selectResourceFootprints(
  sample: FootprintSample | null,
  terminals: readonly ProcessTree[],
  agents: readonly ProcessTree[]
): ReadonlyMap<number, number> | undefined {
  const footprints = sample?.footprints
  const missing = ({ rows }: ProcessTree): boolean =>
    !footprints || !hasProcessFootprintCoverage(rows, footprints)
  if (
    !sample ||
    terminals.some(missing) ||
    agents.some(missing) ||
    !isFootprintSampleFresh(sample)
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
  return footprintBasis ? footprints : undefined
}
