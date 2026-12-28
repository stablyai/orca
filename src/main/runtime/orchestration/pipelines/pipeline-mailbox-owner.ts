import type { RunRow } from '../db/orchestration-records'
import { OrchestrationError } from '../orchestration-error'

const PIPELINE_COORDINATOR_PREFIX = 'pipeline:'

export function pipelineCoordinatorHandle(id: string): string {
  return `${PIPELINE_COORDINATOR_PREFIX}${id}`
}

export function isPipelineCoordinated(
  run: Pick<RunRow, 'coordinator_handle'> | undefined
): boolean {
  return Boolean(run?.coordinator_handle?.startsWith(PIPELINE_COORDINATOR_PREFIX))
}

/** A pipeline's Run mail is its driver's alone. */
export function refusePipelineMailboxConsumer(
  run: Pick<RunRow, 'id' | 'coordinator_handle'> | undefined
): void {
  if (run && isPipelineCoordinated(run)) {
    throw new OrchestrationError(
      'consumer_fenced',
      `Run ${run.id} belongs to its PipelineDriver. Other callers cannot bind, take or acknowledge its mail. Use pipeline status for diagnostics.`,
      { effectsApplied: false }
    )
  }
}
