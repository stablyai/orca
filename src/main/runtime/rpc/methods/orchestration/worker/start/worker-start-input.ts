import type { z } from 'zod'
import type { WorkerStartParams } from '../../../../../../../shared/rpc-contract/orchestration/orchestration-worker-start-params'

export type WorkerStartInput = z.infer<typeof WorkerStartParams> & {
  /** Set internally when `model`/`effort` were defaulted from `--retry-of`, never supplied by callers. */
  inheritedLaunchPreferences?: boolean
  /** Set internally when `worktree` was defaulted from `--retry-of`, never supplied by callers. */
  inheritedWorktree?: boolean
  /** The named custom agent's own command, resolved from the saved entry on this host. It is never
   *  taken from the caller: the RPC carries the entry's id or name, and the host looks the command
   *  up in Settings, so a worker start cannot introduce a command of its own. */
  launchCommand?: string
  /** Main-internal provider resume identity; never accepted from the public RPC schema. */
  startupEnv?: Record<string, string>
}
