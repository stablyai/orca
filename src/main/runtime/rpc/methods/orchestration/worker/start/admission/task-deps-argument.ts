import { OrchestrationError } from '../../../../../../orchestration/orchestration-error'
import {
  INVALID_ORCHESTRATION_TASK_DEPS_ERROR,
  parseOrchestrationTaskDepsFlag
} from '#shared/orchestration/orchestration-task-deps-flag'

/** Parses the `--deps` JSON argument shared by the local and federated start paths. */
export function parseTaskDeps(value: string | undefined): string[] | undefined {
  if (!value) {
    return undefined
  }
  try {
    return parseOrchestrationTaskDepsFlag(value)
  } catch {
    throw new OrchestrationError('invalid_argument', INVALID_ORCHESTRATION_TASK_DEPS_ERROR)
  }
}
