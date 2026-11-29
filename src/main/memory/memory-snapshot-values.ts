import type {
  MemorySnapshot,
  ProcessCommitMetric
} from '../../shared/diagnostics/process-stats-types'
import { fallbackHostMemory } from './host-memory'
import { getProcessMemoryMetric } from './process-memory-metric'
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

export function emptyMemorySnapshot(): MemorySnapshot {
  const zero = { cpu: 0, memory: 0 }
  return {
    app: { ...zero, main: zero, renderer: zero, other: zero, history: [] },
    worktrees: [],
    host: fallbackHostMemory(),
    processMemoryMetric: getProcessMemoryMetric(),
    totalCpu: 0,
    totalMemory: 0,
    collectedAt: Date.now()
  }
}
