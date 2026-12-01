import type { z } from 'zod'
import type { WorkerStartParams } from '../../../../../../../shared/rpc-contract/orchestration/orchestration-worker-start-params'
import type { RetainedSessionPin } from '../../../../../orchestration/db/worker-terminal/retained-session-of-retry'

export type WorkerStartInput = z.infer<typeof WorkerStartParams> & {
  /** Set internally when `model`/`effort` were defaulted from `--retry-of`, never supplied by callers. */
  inheritedLaunchPreferences?: boolean
  /** Set internally by a `--same-session` retry's admission, never parsed from a caller: the exact
   *  session `terminal` names, rechecked at the claim and the bind. */
  retainedSessionOfRetry?: RetainedSessionPin
}
