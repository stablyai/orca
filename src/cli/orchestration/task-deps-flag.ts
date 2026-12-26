import {
  INVALID_ORCHESTRATION_TASK_DEPS_ERROR,
  ORCHESTRATION_TASK_DEPS_EXAMPLE,
  parseOrchestrationTaskDepsFlag
} from '#shared/orchestration/orchestration-task-deps-flag'
import { RuntimeClientError } from '../runtime/connection/types'

/** Validate `--deps` locally; the runtime re-parses the wire string. */
export function validateTaskDepsFlag(raw: string | undefined): string | undefined {
  if (raw === undefined) {
    return undefined
  }
  try {
    parseOrchestrationTaskDepsFlag(raw)
    return raw
  } catch {
    throw new RuntimeClientError(
      'invalid_argument',
      `${INVALID_ORCHESTRATION_TASK_DEPS_ERROR}, e.g. '${ORCHESTRATION_TASK_DEPS_EXAMPLE}'`
    )
  }
}
