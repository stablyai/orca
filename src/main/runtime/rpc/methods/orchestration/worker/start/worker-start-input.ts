import type { z } from 'zod'
import type { WorkerStartParams } from '../../../../../../../shared/rpc-contract/orchestration/orchestration-worker-start-params'
import type { RunRow } from '../../../../../orchestration/db/orchestration-records'

export type ChartRunWorkerLaunch = {
  readonly run: RunRow
  readonly callerWorktreeId: string
}

export type WorkerStartInput = z.infer<typeof WorkerStartParams> & {
  /** Set internally when `model`/`effort` were defaulted from `--retry-of` or a follow-up, never supplied by callers. */
  inheritedLaunchPreferences?: boolean
  /** Set internally when `worktree` was defaulted from `--retry-of`, never supplied by callers. */
  inheritedWorktree?: boolean
}
