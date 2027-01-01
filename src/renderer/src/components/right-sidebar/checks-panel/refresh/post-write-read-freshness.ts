import { useAppStore } from '@/store/index'

/** Whether a post-write PR read published a newer entry; a swallowed failure or removed entry fails confirmation. */
export function watchPostWritePrFreshness(prCacheKey: string): () => boolean {
  const prFetchedAt = prCacheKey ? useAppStore.getState().prCache[prCacheKey]?.fetchedAt : undefined
  return () => {
    const after = prCacheKey ? useAppStore.getState().prCache[prCacheKey] : undefined
    return (
      !prCacheKey ||
      (after !== undefined && (prFetchedAt === undefined || after.fetchedAt > prFetchedAt))
    )
  }
}

/** Whether a post-write card read published a fresh provider or legacy reply; cached, stale, or missing replies fail confirmation. */
export function watchPostWriteCardFreshness(hostedReviewCacheKey: string): () => boolean {
  const cardReadGeneration = hostedReviewCacheKey
    ? (useAppStore.getState().hostedReviewCache[hostedReviewCacheKey]?.readGeneration ?? 0)
    : 0
  return () => {
    const after = hostedReviewCacheKey
      ? useAppStore.getState().hostedReviewCache[hostedReviewCacheKey]
      : undefined
    return (
      !hostedReviewCacheKey ||
      (after !== undefined &&
        (after.readOutcome === 'provider' || after.readOutcome === 'legacy') &&
        (after.readGeneration ?? 0) > cardReadGeneration)
    )
  }
}
