// Single shared document/window presence listeners for bot hooks so N bots attach 1 listener, not N.
type VisibilitySubscription = { listener: () => void }
const subscriptions = new Set<VisibilitySubscription>()
const focusSubscriptions = new Set<VisibilitySubscription>()
const resumeSubscriptions = new Set<VisibilitySubscription>()
let unsubscribeSystemResumed: (() => void) | null = null

function dispatch(set: Set<VisibilitySubscription>, label: string): void {
  for (const sub of Array.from(set)) {
    if (!set.has(sub)) {
      continue
    }
    try {
      sub.listener()
    } catch (error) {
      console.error(`[bots] ${label} listener failed:`, error)
    }
  }
}

function dispatchVisibilityChange(): void {
  dispatch(subscriptions, 'visibilitychange')
}

function dispatchWindowFocus(): void {
  dispatch(focusSubscriptions, 'window focus')
}

function dispatchSystemResumed(): void {
  dispatch(resumeSubscriptions, 'system resumed')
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

export function onBotWindowFocus(listener: () => void): () => void {
  const sub: VisibilitySubscription = { listener }
  if (focusSubscriptions.size === 0 && typeof window !== 'undefined') {
    window.addEventListener('focus', dispatchWindowFocus)
  }
  focusSubscriptions.add(sub)
  return () => {
    if (
      focusSubscriptions.delete(sub) &&
      focusSubscriptions.size === 0 &&
      typeof window !== 'undefined'
    ) {
      window.removeEventListener('focus', dispatchWindowFocus)
    }
  }
}

export function onBotSystemResumed(listener: () => void): () => void {
  const sub: VisibilitySubscription = { listener }
  if (resumeSubscriptions.size === 0) {
    const subscribe = typeof window !== 'undefined' ? window.api?.ui?.onSystemResumed : undefined
    unsubscribeSystemResumed =
      typeof subscribe === 'function' ? subscribe(dispatchSystemResumed) : null
  }
  resumeSubscriptions.add(sub)
  return () => {
    if (resumeSubscriptions.delete(sub) && resumeSubscriptions.size === 0) {
      unsubscribeSystemResumed?.()
      unsubscribeSystemResumed = null
    }
  }
}

export function documentHidden(): boolean {
  return typeof document !== 'undefined' && document.visibilityState === 'hidden'
}
