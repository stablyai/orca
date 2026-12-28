import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  type RefObject
} from 'react'
import { Animated, Platform, type GestureResponderEvent, type ScrollViewProps } from 'react-native'
import { mergeHeldOrder } from '../../../../src/shared/collections/held-order'
import { useAppLeavesForeground } from '../../mobile-web-shell/session/use-app-leaves-foreground'

const ORDER_HOLD_TAIL_MS = 800
type Motion = 'drag' | 'momentum'
type DeferredLists = Set<() => void>
export type ListOrderHold = RefObject<DeferredLists | null> | null

function holdTail(release: () => void, animated?: ScrollViewProps['onScroll']) {
  let until = performance.now() + ORDER_HOLD_TAIL_MS
  const extend = () => {
    until = performance.now() + ORDER_HOLD_TAIL_MS
  }
  const check = () => {
    const remaining = until - performance.now()
    if (remaining > 0) {
      timer = setTimeout(check, Math.ceil(remaining))
    } else {
      release()
    }
  }
  let timer = setTimeout(check, ORDER_HOLD_TAIL_MS)
  if (animated) {
    Animated.forkEvent(animated, extend)
  }
  return {
    extend,
    cancel() {
      clearTimeout(timer)
      if (animated) {
        Animated.unforkEvent(animated, extend)
      }
    }
  }
}

/** Keep tap targets still through the end of a drag or fling. */
export function useOrderHold(active: boolean, onScroll?: ScrollViewProps['onScroll']) {
  const holding = useRef<DeferredLists | null>(null)
  const motion = useRef<Motion | null>(null)
  const tail = useRef<ReturnType<typeof holdTail> | null>(null)
  const reset = useCallback(() => {
    motion.current = null
    tail.current?.cancel()
    tail.current = null
  }, [])
  const release = useCallback(() => {
    reset()
    const deferred = holding.current
    holding.current = null
    deferred?.forEach((update) => update())
  }, [reset])

  useAppLeavesForeground(release)
  useEffect(() => {
    if (!active) {
      release()
    }
    return reset
  }, [active, release, reset])

  const scrollProps = useMemo(() => {
    if (!active) {
      return {}
    }
    const begin = (kind: Motion) => {
      reset()
      motion.current = kind
      holding.current ??= new Set()
    }
    // Android can swallow taps after a cancelled fling. Track the existing header event instead.
    const animated = Platform.OS === 'android' ? onScroll : undefined
    const settle = (kind: Motion) => {
      if (motion.current === kind) {
        motion.current = null
        tail.current = holdTail(release, animated)
      }
    }
    // Web only delivers scroll events. Keep the native header animation off the JS thread.
    if (Platform.OS === 'web') {
      const scroll: NonNullable<ScrollViewProps['onScroll']> = (event) => {
        onScroll?.(event)
        holding.current ??= new Set()
        if (tail.current) {
          tail.current.extend()
        } else {
          tail.current = holdTail(release)
        }
      }
      return { onScroll: scroll }
    }
    return {
      onScrollBeginDrag: () => begin('drag'),
      onScrollEndDrag: () => settle('drag'),
      onMomentumScrollBegin: animated ? undefined : () => begin('momentum'),
      onMomentumScrollEnd: animated ? undefined : () => settle('momentum'),
      // Android can interrupt a fling or drag without sending its end event.
      onTouchStart: (event: GestureResponderEvent) => {
        if (motion.current && event.nativeEvent.touches.length <= 1) {
          settle(motion.current)
        }
      },
      onTouchCancel: () => settle('drag')
    }
  }, [active, onScroll, release, reset])

  return { holding, scrollProps }
}

/** Retain the last displayed order during motion, using the latest content and membership. */
export function useHeldListOrder<T>(
  items: readonly T[],
  getKey: (item: T) => string,
  holdOrder: ListOrderHold,
  options?: { secondary?: ListOrderHold; merge?: typeof mergeHeldOrder }
): readonly T[] {
  const { secondary, merge = mergeHeldOrder } = options ?? {}
  const hold = holdOrder?.current ? holdOrder : secondary
  const deferred = hold?.current
  const [, refresh] = useReducer((revision: number) => revision + 1, 0)
  const displayed = useRef(items)
  const ordered = useMemo(() => {
    const previous = displayed.current
    if (
      !deferred ||
      items === previous ||
      (items.length === previous.length &&
        items.every((item, index) => getKey(item) === getKey(previous[index]!)))
    ) {
      return items
    }
    const liveKeys = items.map(getKey)
    const heldKeys = merge(previous.map(getKey), liveKeys)
    if (heldKeys.every((key, index) => key === liveKeys[index])) {
      return items
    }
    const byKey = new Map<string, T>()
    liveKeys.forEach((key, index) => byKey.set(key, items[index]!))
    return heldKeys.map((key) => byKey.get(key)!)
  }, [getKey, deferred, items, merge])
  useLayoutEffect(() => {
    displayed.current = ordered
    // Gestures never render the tab. Only lists that deferred an actual move need a refresh.
    if (!deferred || ordered === items) {
      return
    }
    if (hold?.current !== deferred) {
      refresh()
      return
    }
    deferred.add(refresh)
    return () => {
      deferred.delete(refresh)
    }
  }, [ordered, items, hold, deferred])
  return ordered
}
