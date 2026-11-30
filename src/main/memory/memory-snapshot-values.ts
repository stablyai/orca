import type {
  MemorySnapshot,
  ProcessCommitMetric
} from '../../shared/diagnostics/process-stats-types'
import { clampMemoryMetric } from './memory-metric-clamp'

export { clampMemoryMetric } from './memory-metric-clamp'

const PROCESS_COMMIT_METRIC: ProcessCommitMetric = 'private-bytes'

/** Omit unmeasured commit values; zero must mean measured zero. */
export function optionalCommitField(
  hasPrivateMemory: boolean,
  privateMemory: number
): { privateMemory?: number } {
  return hasPrivateMemory ? { privateMemory: clampMemoryMetric(privateMemory) } : {}
}

export function snapshotCommitFields(
  hasPrivateMemory: boolean,
  totalPrivateMemory: number
): Pick<MemorySnapshot, 'processCommitMetric' | 'totalPrivateMemory'> {
  return hasPrivateMemory
    ? {
        processCommitMetric: PROCESS_COMMIT_METRIC,
        totalPrivateMemory: clampMemoryMetric(totalPrivateMemory)
      }
    : {}
}
