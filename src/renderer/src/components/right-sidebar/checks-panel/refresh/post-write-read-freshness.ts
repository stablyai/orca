import { useAppStore } from '@/store/index'

/** Whether reads after a write published fresh data: a swallowed PR failure or a cached card reply leaves the old state. */
export function watchPostWriteReadFreshness(
  prCacheKey: string,
  hostedReviewCacheKey: string
): { pr: () => boolean; card: () => boolean } {
  const before = useAppStore.getState()
  const prFetchedAt = before.prCache[prCacheKey]?.fetchedAt
  const cardGeneration = before.hostedReviewCache[hostedReviewCacheKey]?.providerReadGeneration ?? 0
  return {
    pr: () => !prCacheKey || useAppStore.getState().prCache[prCacheKey]?.fetchedAt !== prFetchedAt,
    // Older servers never report provider reads, so a zero generation can't prove staleness.
    card: () =>
      cardGeneration === 0 ||
      (useAppStore.getState().hostedReviewCache[hostedReviewCacheKey]?.providerReadGeneration ??
        0) > cardGeneration
  }
}
