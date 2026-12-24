import type { RetainedRemoteRuntimeSubscription } from './runtime-environment-subscription-setup'

/** Closes a server's streams, or only those of one method, and tells their windows. */
export function closeRetainedSubscriptions(
  subscriptions: Map<string, RetainedRemoteRuntimeSubscription>,
  environmentId: string,
  method?: string
): number {
  let closed = 0
  // Removed runtimes must release terminal/browser sockets before renderer teardown.
  for (const [subscriptionId, subscription] of subscriptions) {
    if (
      subscription.environmentId !== environmentId ||
      (method !== undefined && subscription.method !== method)
    ) {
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
