import type { PendingRuntimeSubscription } from './runtime-environment-subscription-setup'

/** Closes a server's streams, or only those of some methods, and tells their windows. */
export function closeSubscriptions(
  subscriptions: Map<string, PendingRuntimeSubscription>,
  environmentId: string,
  matches: (method: string) => boolean = () => true
): number {
  let closed = 0
  // Removed runtimes must release terminal/browser sockets before renderer teardown.
  for (const [subscriptionId, subscription] of subscriptions) {
    if (subscription.environmentId !== environmentId || !matches(subscription.method)) {
      continue
    }
    closed += 1
    subscriptions.delete(subscriptionId)
    // Isolate close and notification failures so neither strands this environment's sibling subscriptions.
    try {
      subscription.close()
    } catch (error) {
      console.warn('[runtime-environments] subscription close failed during retirement:', error)
    }
    try {
      // Shared-control logical close does not call back.
      subscription.notifyClosed()
    } catch (error) {
      console.warn('[runtime-environments] subscription close notice failed:', error)
    }
  }
  return closed
}
