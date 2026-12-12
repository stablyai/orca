import { useCallback, useRef } from 'react'

/**
 * The compact shell's action token. New authority bumps it (retiring the previous token, which closes
 * that action's open prompt as Cancel); an accepted action's own close keeps it. Once the visit ends
 * (`disposedRef`), every token is stale, so a late Cancel/Discard continuation has no effect.
 */
export function useSettingsActionToken() {
  const tokenRef = useRef(0)
  const disposedRef = useRef(false)
  const retiredListenersRef = useRef(new Map<number, Set<() => void>>())
  const bumpToken = useCallback((): number => {
    const retired = tokenRef.current
    tokenRef.current += 1
    const listeners = retiredListenersRef.current.get(retired)
    retiredListenersRef.current.delete(retired)
    listeners?.forEach((listener) => listener())
    return tokenRef.current
  }, [])
  const isCurrent = useCallback(
    (token: number) => !disposedRef.current && token === tokenRef.current,
    []
  )
  const onTokenRetired = useCallback((token: number, listener: () => void) => {
    if (disposedRef.current || token !== tokenRef.current) {
      listener()
      return () => {}
    }
    const listeners = retiredListenersRef.current.get(token) ?? new Set<() => void>()
    listeners.add(listener)
    retiredListenersRef.current.set(token, listeners)
    return () => {
      listeners.delete(listener)
    }
  }, [])
  return { tokenRef, disposedRef, bumpToken, isCurrent, onTokenRetired }
}
