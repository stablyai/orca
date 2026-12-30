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
// A tap's click lands just after the lift, and its row keeps still while it answers.
const LIFT_TAIL_MS = 300
// A lift never reaches the list when what it touched was replaced.
const LONGEST_TOUCH_MS = 3_000
type Motion = 'drag' | 'momentum'
type DeferredLists = Set<() => void>
export type ListOrderHold = RefObject<DeferredLists | null> | null
/** Spread on the list. Its touches are heard on their way down, beside the list's own handlers. */
export type OrderHoldProps = Pick<
  ScrollViewProps,
  | 'onScroll'
  | 'onScrollEndDrag'
  | 'onMomentumScrollBegin'
  | 'onMomentumScrollEnd'
  | 'onTouchStart'
  | 'onTouchCancel'
> & {
  onScrollBeginDrag?: () => void
  onTouchStartCapture?: () => void
  onTouchEndCapture?: (event: GestureResponderEvent) => void
  onTouchCancelCapture?: (event: GestureResponderEvent) => void
}

function holdTail(
  release: () => void,
  ms = ORDER_HOLD_TAIL_MS,
  animated?: ScrollViewProps['onScroll']
) {
  let until = performance.now() + ms
  const extend = (by: number) => {
    until = performance.now() + by
  }
  const moved = () => extend(ORDER_HOLD_TAIL_MS)
  const check = () => {
    const remaining = until - performance.now()
    if (remaining > 0) {
      timer = setTimeout(check, Math.ceil(remaining))
    } else {
      release()
    }
  }
  let timer = setTimeout(check, ms)
  if (animated) {
    Animated.forkEvent(animated, moved)
  }
  return {
    extend,
    cancel() {
      clearTimeout(timer)
      if (animated) {
        Animated.unforkEvent(animated, moved)
      }
    }
  }
}

/** Keep tap targets still from the touch through the end of a tap, drag or fling. */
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

  const scrollProps = useMemo((): OrderHoldProps => {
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
        tail.current = holdTail(release, ORDER_HOLD_TAIL_MS, animated)
      }
    }
    // Web only delivers scroll and touch events. Keep the native header animation off the JS thread.
    if (Platform.OS === 'web') {
      let scrolledAt = -Infinity
      const hold = (ms: number) => {
        reset()
        holding.current ??= new Set()
        tail.current = holdTail(release, ms)
      }
      const touch = () => {
        hold(LONGEST_TOUCH_MS)
        motion.current = 'drag'
      }
      const lift = (event: GestureResponderEvent) => {
        if (event.nativeEvent.touches.length === 0) {
          const scrollTail = scrolledAt + ORDER_HOLD_TAIL_MS - performance.now()
          hold(Math.max(LIFT_TAIL_MS, scrollTail))
        }
      }
      const scroll: NonNullable<ScrollViewProps['onScroll']> = (event) => {
        onScroll?.(event)
        scrolledAt = performance.now()
        if (tail.current) {
          tail.current.extend(motion.current ? LONGEST_TOUCH_MS : ORDER_HOLD_TAIL_MS)
        } else {
          hold(ORDER_HOLD_TAIL_MS)
        }
      }
      return {
        onScroll: scroll,
        onTouchStartCapture: touch,
        onTouchEndCapture: lift,
        onTouchCancelCapture: lift
      }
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

/** What a list shows, kept as it was while a finger or a fling is on it: news lands once it is let go. */
export function useStillWhileHeld<T>(value: T, holdOrder: ListOrderHold): T {
  const deferred = holdOrder?.current
  const [, refresh] = useReducer((revision: number) => revision + 1, 0)
  const displayed = useRef(value)
  const shown = deferred ? displayed.current : value
  useLayoutEffect(() => {
    displayed.current = shown
    if (!deferred || shown === value) {
      return
    }
    if (holdOrder?.current !== deferred) {
      refresh()
      return
    }
    deferred.add(refresh)
    return () => {
      deferred.delete(refresh)
    }
  }, [shown, value, holdOrder, deferred])
  return shown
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
