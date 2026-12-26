import { probeRepoPackIndexDirectory } from './repo-pack-index-state'
import { repackFailureCause, type PackRepackLateFinish } from './repo-pack-repack-policy'

/** Waits out a repack whose attempt already ended, so the attempt's own signal can no longer be used. */
export async function readLateRepackFinish(
  finished: Promise<{ error?: unknown }>,
  store: { directory: string },
  before: { eligiblePackCountExact: number },
  isPromisorRepo: boolean
): Promise<PackRepackLateFinish> {
  const { error } = await finished
  if (error !== undefined) {
    return { outcome: 'failed', blockedBy: repackFailureCause(error) }
  }
  const after = await probeRepoPackIndexDirectory(
    store.directory,
    1,
    new AbortController().signal
  ).catch(() => undefined)
  const packsAfter = after?.timedOut ? undefined : after?.eligiblePackCountExact
  if (packsAfter !== undefined && packsAfter >= before.eligiblePackCountExact) {
    return { outcome: 'no_progress', packsAfter }
  }
  // The index refresh that promisor repos need is left to a later attempt.
  return { outcome: isPromisorRepo ? 'repacked_unindexed' : 'repacked', packsAfter }
}
