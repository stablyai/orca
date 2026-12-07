import type { z } from 'zod'
import type { WorkerStartParams } from '../../../../../../../shared/rpc-contract/orchestration/orchestration-worker-start-params'

export type WorkerStartInheritedLaunchPreferences = boolean | 'retry' | 'bot'

export type WorkerStartInput = z.infer<typeof WorkerStartParams> & {
  /** Set internally when `model`/`effort` were defaulted from `--retry-of`, a follow-up, or a bot's `workerLaunch`, never supplied by callers. */
  inheritedLaunchPreferences?: WorkerStartInheritedLaunchPreferences
  /** Set internally when `worktree` was defaulted from `--retry-of`, never supplied by callers. */
  inheritedWorktree?: boolean
}
