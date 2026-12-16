type AsyncAction = (...args: unknown[]) => Promise<unknown>

type AsyncActionKeys<T> = {
  [K in keyof T]-?: T[K] extends (...args: never[]) => Promise<unknown> ? K : never
}[keyof T]

/**
 * Stubs Promise-returning actions so their implementation chunk loads on first call, not at boot.
 * Call inside a slice creator so each store instance owns its actions; a failed import is retried.
 */
export function deferAsyncActions<T, const K extends AsyncActionKeys<T>>(
  load: () => Promise<T>,
  keys: readonly K[]
): Pick<T, K> {
  let pending: Promise<T> | null = null
  const loadOnce = (): Promise<T> => {
    pending ??= load().catch((error: unknown) => {
      pending = null
      throw error
    })
    return pending
  }
  const stubs: Partial<Record<K, AsyncAction>> = {}
  for (const key of keys) {
    stubs[key] = (...args) =>
      loadOnce().then((actions) => {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: K only admits keys whose values are Promise-returning functions; args come from that same signature.
        const action = actions[key] as AsyncAction
        return action(...args)
      })
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: every K key was just assigned a stub that forwards its exact arguments and returns the loaded action's promise.
  return stubs as Pick<T, K>
}
