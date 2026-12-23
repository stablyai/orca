import { useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import { AppState } from 'react-native'
import { MediaHandleRegistry } from './media-handle-registry'
import { recomputeOn } from '../../hooks/recompute-on'

const readClock = (): number => Date.now()

// Own files per session and sweep on replacement/unmount because abandoned documents cannot release them. Read discard through a ref so fresh closures cannot sweep a live page’s files.
export function useMediaHandleRegistry(args: {
  sessionId: string | null
  discard: (uri: string) => void
}): MediaHandleRegistry {
  const discardRef = useRef(args.discard)
  // Update on commit before passive effects: a native frame in that gap must use the current discard handler.
  useLayoutEffect(() => {
    discardRef.current = args.discard
  }, [args.discard])
  const registry = useMemo(
    () =>
      recomputeOn(
        [args.sessionId],
        () =>
          new MediaHandleRegistry({
            now: readClock,
            discard: (uri) => discardRef.current(uri)
          })
      ),
    [args.sessionId]
  )
  useEffect(() => () => registry.releaseAll(), [registry])
  useEffect(() => {
    registry.setAway(AppState.currentState === 'background')
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'background' || state === 'active') {
        registry.setAway(state === 'background')
      }
    })
    return () => subscription.remove()
  }, [registry])
  return registry
}
