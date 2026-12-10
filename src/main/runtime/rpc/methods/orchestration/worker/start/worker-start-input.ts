import type { z } from 'zod'
import type { WorkerStartParams } from '../../../../../../../shared/rpc-contract/orchestration/orchestration-worker-start-params'

export type InheritedWorkerLaunchPreferences = boolean | 'retry' | 'bot'

export type WorkerStartInput = z.infer<typeof WorkerStartParams> & {
  /** Set internally when `model`/`effort` were defaulted from `--retry-of`, a follow-up, or a calling bot, never supplied by callers. */
  inheritedLaunchPreferences?: InheritedWorkerLaunchPreferences
  /** Structured seed options inherited from a calling bot's launch when running on its agent. */
  botSeedOptions?: Readonly<Record<string, string>>
  /** Set internally when `worktree` was defaulted from `--retry-of`, never supplied by callers. */
  inheritedWorktree?: boolean
}
