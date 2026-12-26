// Single shared document visibilitychange listener for bot hooks so N bots attach 1 DOM listener, not N.
type VisibilitySubscription = { listener: () => void }
const subscriptions = new Set<VisibilitySubscription>()

function dispatchVisibilityChange(): void {
  for (const sub of Array.from(subscriptions)) {
    if (!subscriptions.has(sub)) {
      continue
    }
    try {
      sub.listener()
    } catch (error) {
      console.error('[bots] visibilitychange listener failed:', error)
    }
  }
}

export function onBotDocumentVisibilityChange(listener: () => void): () => void {
  const sub: VisibilitySubscription = { listener }
  if (subscriptions.size === 0) {
    document.addEventListener('visibilitychange', dispatchVisibilityChange)
  }
  subscriptions.add(sub)
  return () => {
    if (subscriptions.delete(sub) && subscriptions.size === 0) {
      document.removeEventListener('visibilitychange', dispatchVisibilityChange)
    }
  }
}
