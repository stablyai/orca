import type { Query, QueryClient } from '@tanstack/react-query'

let asks = 0
const lastAsk = new WeakMap<Query, number>()

/** Called as a family's read goes out. */
export function noteHostQueryAsked(queryClient: QueryClient, queryHash: string): void {
  const query = queryClient.getQueryCache().get(queryHash)
  if (query) {
    lastAsk.set(query, ++asks)
  }
}

/**
 * Whether one query's newest read went out before another's, so it can lack a change the other saw.
 * `dataUpdatedAt` can't say: a slow answer lands after a change it was read before.
 */
export function hostQueryAskedBefore(
  queryClient: QueryClient,
  queryHash: string,
  otherHash: string
): boolean {
  const orderOf = (hash: string) => {
    const query = queryClient.getQueryCache().get(hash)
    return (query && lastAsk.get(query)) ?? 0
  }
  return orderOf(queryHash) < orderOf(otherHash)
}
