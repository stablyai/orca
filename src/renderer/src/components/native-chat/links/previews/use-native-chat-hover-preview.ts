import { useEffect, useEffectEvent, useState, useSyncExternalStore } from 'react'

export type HoverPreviewState<T> =
  | { status: 'loading' }
  | { status: 'ready'; value: T }
  | { status: 'failed' }

const subscribeNothing = (): (() => void) => () => {}
const readNothing = (): null => null

/** Paints a cached answer at once, then refreshes it; `key` names what is being previewed. */
export function useNativeChatHoverPreview<T>(
  key: string,
  read: () => T | null,
  load: () => Promise<T | null>,
  subscribe?: (listener: () => void) => () => void
): { state: HoverPreviewState<T>; retry: () => void } {
  const [attempt, setAttempt] = useState(0)
  const [request, setRequest] = useState<{ state: HoverPreviewState<T>; cached: T | null }>(() => {
    const cached = read()
    return { cached, state: cached ? { status: 'ready', value: cached } : { status: 'loading' } }
  })
  const latest = useSyncExternalStore(subscribe ?? subscribeNothing, subscribe ? read : readNothing)
  const startLoad = useEffectEvent(load)
  const finish = useEffectEvent((value: T | null) => {
    setRequest({ cached: read(), state: value ? { status: 'ready', value } : { status: 'failed' } })
  })
  useEffect(() => {
    let cancelled = false
    startLoad().then(
      (value) => !cancelled && finish(value),
      () => !cancelled && finish(null)
    )
    return () => {
      cancelled = true
    }
  }, [key, attempt])
  // An old snapshot can't conceal a failed retry. A later successful read can recover the card.
  const state =
    latest && (request.state.status === 'ready' || latest !== request.cached)
      ? ({ status: 'ready', value: latest } as const)
      : request.state
  return {
    state,
    retry: () => {
      setRequest({ cached: read(), state: { status: 'loading' } })
      setAttempt((value) => value + 1)
    }
  }
}
