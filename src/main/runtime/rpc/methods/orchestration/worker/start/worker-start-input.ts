import type { z } from 'zod'
import type { WorkerStartParams } from '../../../../../../../shared/rpc-contract/orchestration/orchestration-worker-start-params'
import type { ArchivedWorkerResume } from './worker-start-archive-resume'

export type WorkerStartInput = z.infer<typeof WorkerStartParams> & {
  /** Set internally when `model`/`effort` were defaulted from `--retry-of` or a follow-up, never supplied by callers. */
  inheritedLaunchPreferences?: boolean
  /** Set internally when `worktree` was defaulted from `--retry-of`, never supplied by callers. */
  inheritedWorktree?: boolean
  /** Set internally once `resumeFrom` restored the archive into this start's worktree. */
  archivedResume?: ArchivedWorkerResume
  /** Set internally for an attached tester or reviewer: its role's git guard and own directories. */
  attachEnv?: Record<string, string>
}
