import { vi } from 'vitest'

/** A session-bag stand-in: named members as given, every other member a no-op function. */
export function paneSessionStub(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const fns = new Map<PropertyKey, unknown>()
  return new Proxy(overrides, {
    get: (target, key) => {
      if (typeof key === 'string' && key in target) {
        return target[key]
      }
      if (key === 'then' || key === 'predictiveEcho' || key === 'tspPaneHost') {
        return undefined
      }
      if (!fns.has(key)) {
        fns.set(key, vi.fn())
      }
      return fns.get(key)
    }
  })
}
