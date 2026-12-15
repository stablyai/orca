import {
  isAutomationMaxParallelRuns,
  MAX_AUTOMATION_PARALLEL_RUNS
} from '../../shared/automations/queue/automation-queue-types'
import { getOptionalStringFlag } from '../arguments/flags'
import { RuntimeClientError } from '../runtime/connection/types'

/** `none` clears the limit (null); omitted keeps it (undefined). */
export function getMaxParallelRunsFlag(
  flags: Map<string, string | boolean>
): number | null | undefined {
  const raw = getOptionalStringFlag(flags, 'max-parallel-runs')
  if (raw === undefined) {
    return undefined
  }
  if (raw === 'none') {
    return null
  }
  const value = Number(raw)
  if (!isAutomationMaxParallelRuns(value)) {
    throw new RuntimeClientError(
      'invalid_argument',
      `--max-parallel-runs takes 1-${MAX_AUTOMATION_PARALLEL_RUNS} or none.`
    )
  }
  return value
}
