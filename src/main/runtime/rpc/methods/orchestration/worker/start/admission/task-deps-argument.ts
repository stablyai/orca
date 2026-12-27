import {
  INVALID_DEPS_ERROR,
  parseOrchestrationTaskDepsFlag
} from '#shared/orchestration/task-deps-flag'
import { OrchestrationError } from '../../../../../../orchestration/orchestration-error'

/** Parses the `--deps` JSON argument shared by the local and federated start paths. */
export function parseTaskDeps(value: string | undefined): string[] | undefined {
  if (!value) {
    return undefined
  }
  try {
    return parseOrchestrationTaskDepsFlag(value)
  } catch {
    throw new OrchestrationError('invalid_argument', INVALID_DEPS_ERROR)
  }
}
