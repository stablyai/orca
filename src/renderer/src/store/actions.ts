import { useAppStore } from './index'
import type { AppState } from './types'

export type AppStoreActions = {
  readonly [
    K in keyof AppState as AppState[K] extends (...args: never[]) => unknown ? K : never
  ]: AppState[K]
}

const IGNORED_PROPS = new Set([
  'then',
  'catch',
  'finally',
  'toJSON',
  'toString',
  'valueOf',
  'constructor',
  '__proto__',
  'prototype',
  '$$typeof',
  '__esModule',
  'default'
])

const actionCache = new Map<string, (...args: unknown[]) => unknown>()

function readAppStoreState(): Record<string, unknown> {
  if (typeof useAppStore.getState === 'function') {
    const state = useAppStore.getState()
    if (state !== null && typeof state === 'object') {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: runtime guard verifies AppState is a non-null object.
      return state as unknown as Record<string, unknown>
    }
  }
  if (typeof useAppStore === 'function') {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: selector-only test doubles accept an identity selector and return their mock state object.
    const state = (useAppStore as unknown as (selector: (s: unknown) => unknown) => unknown)(
      (s) => s
    )
    if (state !== null && typeof state === 'object') {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: runtime guard verifies the mock selector returned a non-null object.
      return state as Record<string, unknown>
    }
  }
  throw new TypeError('useAppStore state is unavailable')
}

function getOrCreateAction(key: string): (...args: unknown[]) => unknown {
  let fn = actionCache.get(key)
  if (!fn) {
    fn = (...args: unknown[]) => {
      const state = readAppStoreState()
      const action = state[key]
      if (typeof action !== 'function') {
        throw new TypeError(`App store action "${key}" is not a function`)
      }
      return Reflect.apply(action, state, args)
    }
    Object.defineProperty(fn, 'name', { value: key })
    actionCache.set(key, fn)
  }
  return fn
}

/** Zero-subscription stable action dispatchers for useAppStore; avoids registering React useSyncExternalStore listeners for constant store methods. */
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: AppStoreActions constrains compile-time property access to function keys of AppState; Proxy returns a cached delegating wrapper per key.
export const appStoreActions = new Proxy(Object.create(null) as AppStoreActions, {
  get(_target, prop) {
    if (typeof prop !== 'string' || IGNORED_PROPS.has(prop)) {
      return undefined
    }
    return getOrCreateAction(prop)
  },
  has(_target, prop) {
    if (typeof prop !== 'string' || IGNORED_PROPS.has(prop)) {
      return false
    }
    try {
      return typeof readAppStoreState()[prop] === 'function'
    } catch {
      return false
    }
  },
  set() {
    return false
  },
  defineProperty() {
    return false
  },
  deleteProperty() {
    return false
  },
  setPrototypeOf() {
    return false
  }
})
