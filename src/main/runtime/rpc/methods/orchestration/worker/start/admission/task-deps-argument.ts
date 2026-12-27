import { parseOrchestrationTaskDepsFlag } from '../../../../../../orchestration/coordinator/dispatch/task-deps-flag'
import { OrchestrationError } from '../../../../../../orchestration/orchestration-error'

/** Parses the `--deps` JSON argument shared by the local and federated start paths. */
export function parseTaskDeps(value: string | undefined): string[] | undefined {
  if (!value) {
    return undefined
  }
  try {
    return parseOrchestrationTaskDepsFlag(value)
  } catch {
    throw new OrchestrationError(
      'invalid_argument',
      'Invalid --deps: must be a JSON array of task IDs'
    )
  }
}
