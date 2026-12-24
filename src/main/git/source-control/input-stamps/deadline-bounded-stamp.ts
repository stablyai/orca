import { runProbeWithinDeadline, type CoalescedProbes } from '../../remotes/coalesced-probe'
import type { WorktreeDiffStamp } from './worktree-diff-stamp'

// A dead home or network mount can stall stat; skip reuse after this instead of stalling the poll.
const STAMP_DEADLINE_MS = 2_000

export type StampProbes<T = WorktreeDiffStamp> = CoalescedProbes<T | null>

/** Null past the deadline. */
export function readStampWithinDeadline<T = WorktreeDiffStamp>(
  probes: StampProbes<T>,
  key: string,
  readStamp: () => Promise<T | null>
): Promise<T | null> {
  return runProbeWithinDeadline(probes, key, readStamp, STAMP_DEADLINE_MS, null)
}
