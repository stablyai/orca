import { withTimeout } from '../../../../shared/concurrency/promise-timeout-fallback'
import { runCoalescedProbe, type CoalescedProbes } from '../../remotes/coalesced-probe'
import type { WorktreeDiffStamp } from './worktree-diff-stamp'

// A dead home or network mount can stall stat; skip reuse after this instead of stalling the poll.
const STAMP_DEADLINE_MS = 2_000

export type StampProbes<T = WorktreeDiffStamp> = CoalescedProbes<T | null>

/** Null past the deadline; a stat still hung from an earlier poll fails fast instead of piling up. */
export async function readStampWithinDeadline<T = WorktreeDiffStamp>(
  probes: StampProbes<T>,
  key: string,
  readStamp: () => Promise<T | null>
): Promise<T | null> {
  const pending = probes.get(key)
  if (pending && Date.now() - pending.startedAt >= STAMP_DEADLINE_MS) {
    return null
  }
  return withTimeout(runCoalescedProbe(probes, key, readStamp), STAMP_DEADLINE_MS, null)
}
