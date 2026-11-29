import type { Store } from './store'

type SettingsListener = Parameters<Store['onSettingsChanged']>[0]

/**
 * Wraps a Store in a Proxy that transparently delegates all property accesses
 * to the current inner store. Call `swapStore(next)` to atomically redirect all
 * future calls — including already-registered `onSettingsChanged` listeners —
 * to the new store without re-registering every IPC handler.
 *
 * `onSettingsChanged` is intercepted to track and replay listeners on the new
 * store after each swap, so live-update subscribers survive a profile switch.
 */

let _swap: ((next: Store) => void) | null = null

export function makeSwappableStore(initial: Store): Store {
  let current: Store = initial

  const settingsListeners = new Set<SettingsListener>()
  const settingsUnsubscribers = new Map<SettingsListener, () => void>()

  _swap = (next: Store): void => {
    for (const [listener, unsub] of settingsUnsubscribers) {
      unsub()
      settingsUnsubscribers.delete(listener)
    }
    current = next
    for (const listener of settingsListeners) {
      settingsUnsubscribers.set(listener, current.onSettingsChanged(listener))
    }
  }

  return new Proxy({} as Store, {
    get(_target, prop) {
      if (prop === 'onSettingsChanged') {
        return (listener: SettingsListener): (() => void) => {
          settingsListeners.add(listener)
          settingsUnsubscribers.set(listener, current.onSettingsChanged(listener))
          return () => {
            settingsListeners.delete(listener)
            settingsUnsubscribers.get(listener)?.()
            settingsUnsubscribers.delete(listener)
          }
        }
      }
      const val = Reflect.get(current as object, prop, current)
      if (typeof val === 'function') {
        return (...args: unknown[]) => (val as (...a: unknown[]) => unknown).apply(current, args)
      }
      return val
    },
    has(_target, prop) {
      return prop in (current as object)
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
