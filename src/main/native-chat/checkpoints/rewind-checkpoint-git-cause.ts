import { runWithGitCause } from '../../observability/git-operation-cause'

export type CheckpointGitCauseReason =
  | 'checkpoint-capture'
  | 'checkpoint-warmup'
  | 'checkpoint-restore'
  | 'checkpoint-cleanup'

/** Attribute checkpoint Git subprocesses in trace logs instead of `unattributed`. */
export function withCheckpointGitCause<T>(
  reason: CheckpointGitCauseReason,
  run: () => Promise<T>
): Promise<T> {
  return runWithGitCause({ family: 'checkpoint', reason, cache: 'uncached' }, undefined, run)
}
