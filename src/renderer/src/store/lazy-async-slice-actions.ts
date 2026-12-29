type AsyncAction = (...args: unknown[]) => Promise<unknown>

type AsyncActionKeys<T> = {
  [K in keyof T]-?: T[K] extends (...args: never[]) => Promise<unknown> ? K : never
}[keyof T]

/** Load-failure results for actions whose contract is never to reject. */
export type DeferredActionFallbacks<T, K extends keyof T> = {
  [P in K]?: T[P] extends (...args: infer A) => Promise<infer R>
    ? (error: unknown, ...args: A) => R
    : never
}

/**
 * Stubs Promise-returning actions so their implementation chunk loads on first call, not at boot.
 * Call inside a slice creator so each store instance owns its actions; a failed import is retried.
 * A key with a fallback resolves to it when the chunk fails to load, so best-effort callers never see a rejection.
 */
export function deferAsyncActions<T, const K extends AsyncActionKeys<T>>(
  load: () => Promise<T>,
  keys: readonly K[],
  fallbacks: NoInfer<DeferredActionFallbacks<T, K>> = {}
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
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: each fallback takes the error followed by its action's own arguments.
    const fallback = fallbacks[key] as ((error: unknown, ...args: unknown[]) => unknown) | undefined
    stubs[key] = (...args) =>
      loadOnce().then(
        (actions) => {
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: K only admits keys whose values are Promise-returning functions; args come from that same signature.
          const action = actions[key] as AsyncAction
          return action(...args)
        },
        // Only load failures fall back; the loaded action's own rejections keep their contract.
        fallback && ((error: unknown) => fallback(error, ...args))
      )
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: every K key was just assigned a stub that forwards its exact arguments and returns the loaded action's promise.
  return stubs as Pick<T, K>
}
