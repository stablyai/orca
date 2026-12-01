import type { Store } from './store'
import { invalidateProfileWorktreeCatalogs } from '../../workspaces/catalog/local-worktree-scan-generation'

type Subscription = {
  bind: (store: Store) => () => void
  unsubscribe: () => void
  invalidate?: () => void
}

let swap: ((next: Store) => void) | undefined
const innerStores = new WeakMap<Store, () => Store>()

/** Capture one profile for asynchronous retirement; the proxy itself deliberately follows cutover. */
export function captureProfileStore(store: Store): Store {
  return innerStores.get(store)?.() ?? store
}

/** Retained methods and subscriptions always follow the currently published store. */
export function makeSwappableStore(initial: Store): Store {
  let current = initial
  const subscriptions = new Set<Subscription>()
  const subscribe = (bind: Subscription['bind'], invalidate?: () => void): (() => void) => {
    const subscription = { bind, unsubscribe: bind(current), invalidate }
    subscriptions.add(subscription)
    return () => {
      subscriptions.delete(subscription)
      subscription.unsubscribe()
    }
  }
  swap = (next) => {
    current = next
    invalidateProfileWorktreeCatalogs()
    for (const subscription of subscriptions) {
      try {
        subscription.unsubscribe()
        subscription.unsubscribe = subscription.bind(current)
      } catch (error) {
        console.error('[store-swap] Could not rebind a store observer:', error)
      }
    }
    // State caches cannot wait for an unrelated first write in the new profile.
    for (const subscription of subscriptions) {
      try {
        subscription.invalidate?.()
      } catch (error) {
        console.error('[store-swap] State observer failed to rebuild:', error)
      }
    }
  }
  const proxy = new Proxy(initial, {
    get(_target, prop) {
      if (prop === 'onSettingsChanged') {
        return (listener: Parameters<Store['onSettingsChanged']>[0]) =>
          subscribe((store) => store.onSettingsChanged(listener))
      }
      if (prop === 'onUIChanged') {
        return (listener: Parameters<Store['onUIChanged']>[0]) =>
          subscribe((store) => store.onUIChanged(listener))
      }
      if (prop === 'onStateWritten') {
        return (listener: Parameters<Store['onStateWritten']>[0]) =>
          subscribe(
            (store) => store.onStateWritten(listener),
            () => listener(undefined)
          )
      }
      if (prop === 'onWorkspaceSessionWritten') {
        return (listener: Parameters<Store['onWorkspaceSessionWritten']>[0]) =>
          subscribe((store) => store.onWorkspaceSessionWritten(listener))
      }
      if (prop === 'onWorkspaceSessionOperationEnded') {
        return (listener: Parameters<Store['onWorkspaceSessionOperationEnded']>[0]) =>
          subscribe((store) => store.onWorkspaceSessionOperationEnded(listener))
      }
      if (prop === 'onWorktreeMetaWritten') {
        return (listener: Parameters<Store['onWorktreeMetaWritten']>[0]) =>
          subscribe((store) => store.onWorktreeMetaWritten(listener))
      }
      const value: unknown = Reflect.get(current, prop)
      if (typeof value === 'function') {
        return (...args: unknown[]) => Reflect.apply(Reflect.get(current, prop), current, args)
      }
      return value
    },
    has(_target, prop) {
      return prop in current
    }
  })
  innerStores.set(proxy, () => current)
  return proxy
}

export function swapStore(next: Store): void {
  if (!swap) {
    throw new Error('[store-swap] makeSwappableStore not yet called')
  }
  swap(next)
}
