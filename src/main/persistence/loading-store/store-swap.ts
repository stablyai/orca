import type { Store } from './store'

type SettingsListener = Parameters<Store['onSettingsChanged']>[0]
type UIListener = Parameters<Store['onUIChanged']>[0]
type StoreMethod = (...args: unknown[]) => unknown

/**
 * Wraps a Store in a Proxy that transparently delegates all property accesses
 * to the current inner store. Call `swapStore(next)` to atomically redirect all
 * future calls — including already-registered `onSettingsChanged`/`onUIChanged`
 * listeners — to the new store without re-registering every IPC handler.
 *
 * Both subscription methods are intercepted: the proxy accumulates every
 * registered listener and re-subscribes it to the new store on each swap, so
 * live-update subscribers (settings AND UI state) survive a profile switch.
 */

let _swap: ((next: Store) => void) | null = null

export function makeSwappableStore(initial: Store): Store {
  let current: Store = initial

  const settingsListeners = new Set<SettingsListener>()
  const uiListeners = new Set<UIListener>()
  const unsubscribers = new Map<SettingsListener | UIListener, () => void>()

  _swap = (next: Store): void => {
    for (const [listener, unsub] of unsubscribers) {
      unsub()
      unsubscribers.delete(listener)
    }
    current = next
    for (const listener of settingsListeners) {
      unsubscribers.set(listener, current.onSettingsChanged(listener))
    }
    for (const listener of uiListeners) {
      unsubscribers.set(listener, current.onUIChanged(listener))
    }
  }

  // The Proxy target is never read directly — every trap below delegates to
  // `current` instead — so an empty object stands in for Store's shape.
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: see comment above
  return new Proxy({} as Store, {
    get(_target, prop) {
      if (prop === 'onSettingsChanged') {
        return (listener: SettingsListener): (() => void) => {
          settingsListeners.add(listener)
          unsubscribers.set(listener, current.onSettingsChanged(listener))
          return () => {
            settingsListeners.delete(listener)
            unsubscribers.get(listener)?.()
            unsubscribers.delete(listener)
          }
        }
      }
      if (prop === 'onUIChanged') {
        return (listener: UIListener): (() => void) => {
          uiListeners.add(listener)
          unsubscribers.set(listener, current.onUIChanged(listener))
          return () => {
            uiListeners.delete(listener)
            unsubscribers.get(listener)?.()
            unsubscribers.delete(listener)
          }
        }
      }
      // The Proxy `get` trap receives `prop: string | symbol`; Store has no
      // index signature (it is a concrete class), so forwarding an arbitrary
      // member read requires this cast. Every property is delegated to
      // `current`, which is always a real Store instance — the cast only
      // widens the key type, it does not fabricate a value.
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: see comment above
      const key = prop as keyof Store
      const val = current[key]
      if (typeof val === 'function') {
        // `val` is a method read off `current`'s prototype; this only forwards
        // the call with its original arguments to the same instance that owned
        // it when we read it, so widening to a generic function type is sound.
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: see comment above
        const method = val as StoreMethod
        return (...args: unknown[]) => method.apply(current, args)
      }
      return val
    },
    has(_target, prop) {
      return prop in current
    }
  })
}

/** Swap the active inner store; throws if makeSwappableStore hasn't been called yet. */
export function swapStore(next: Store): void {
  if (!_swap) {
    throw new Error('[store-swap] makeSwappableStore not yet called')
  }
  _swap(next)
}
