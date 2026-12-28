import { useAppStore } from '@/store/index'

/** Whether reads after a write published fresh data: a swallowed PR failure, removed entry, or cached card reply fails confirmation. */
export function watchPostWriteReadFreshness(
  prCacheKey: string,
  hostedReviewCacheKey: string
): { pr: () => boolean; card: () => boolean } {
  const before = useAppStore.getState()
  const prFetchedAt = before.prCache[prCacheKey]?.fetchedAt
  const beforeCard = before.hostedReviewCache[hostedReviewCacheKey]
  const cardProviderGeneration = beforeCard?.providerReadGeneration ?? 0
  const cardReadGeneration = beforeCard?.readGeneration ?? 0
  return {
    pr: () => {
      const after = prCacheKey ? useAppStore.getState().prCache[prCacheKey] : undefined
      return (
        !prCacheKey ||
        (after !== undefined && (prFetchedAt === undefined || after.fetchedAt > prFetchedAt))
      )
    },
    card: () => {
      const after = hostedReviewCacheKey
        ? useAppStore.getState().hostedReviewCache[hostedReviewCacheKey]
        : undefined
      return (
        !hostedReviewCacheKey ||
        (after !== undefined &&
          ((after.providerReadGeneration ?? 0) > cardProviderGeneration ||
            (after.readOutcome === 'legacy' && (after.readGeneration ?? 0) > cardReadGeneration)))
      )
    }
  }
}
