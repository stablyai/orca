import type { z } from 'zod'
import type { WorkerStartParams } from '../../../../../../../shared/rpc-contract/orchestration/orchestration-worker-start-params'

export type WorkerStartInput = z.infer<typeof WorkerStartParams> & {
  /** Set internally when `model`/`effort` were defaulted from `--retry-of`, never supplied by callers. */
  inheritedLaunchPreferences?: boolean
  /** Set internally when `worktree` was defaulted from `--retry-of`, never supplied by callers. */
  inheritedWorktree?: boolean
}

export function stripInternalWorkerStartInput(
  params: WorkerStartInput
): z.infer<typeof WorkerStartParams> {
  const {
    inheritedLaunchPreferences: _inheritedLaunchPreferences,
    inheritedWorktree: _inheritedWorktree,
    ...publicParams
  } = params
  return publicParams
}
