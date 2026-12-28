import { useEffect, useMemo, useRef, useState } from 'react'

/** Short settle tail after scroll ends so a tap landing right after a flick still hits its row. */
const ORDER_HOLD_TAIL_MS = 800

export type OrderHoldScrollProps = {
  onScrollBeginDrag: () => void
  onScrollEndDrag: () => void
  onMomentumScrollBegin: () => void
  onMomentumScrollEnd: () => void
  onTouchStart: () => void
  onTouchCancel: () => void
}

/**
 * Hold a scrollable list's row order while the user drags or flings it, plus a short settle tail.
 */
export function useOrderHold(active: boolean): {
  holding: boolean
  scrollProps: OrderHoldScrollProps
} {
  const [holding, setHolding] = useState(false)
  const draggingRef = useRef(false)
  const momentumRef = useRef(false)
  const releaseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  if (!active && holding) {
    setHolding(false)
  }

  useEffect(() => {
    if (!active) {
      if (releaseTimerRef.current !== null) {
        clearTimeout(releaseTimerRef.current)
        releaseTimerRef.current = null
      }
      draggingRef.current = false
      momentumRef.current = false
    }
  }, [active])

  useEffect(() => {
    return () => {
      if (releaseTimerRef.current !== null) {
        clearTimeout(releaseTimerRef.current)
        releaseTimerRef.current = null
      }
    }
  }, [])

  const scrollProps = useMemo<OrderHoldScrollProps>(() => {
    const clearReleaseTimer = () => {
      if (releaseTimerRef.current !== null) {
        clearTimeout(releaseTimerRef.current)
        releaseTimerRef.current = null
      }
    }

    const scheduleRelease = () => {
      clearReleaseTimer()
      releaseTimerRef.current = setTimeout(() => {
        releaseTimerRef.current = null
        draggingRef.current = false
        momentumRef.current = false
        setHolding(false)
      }, ORDER_HOLD_TAIL_MS)
    }

    return {
      onScrollBeginDrag: () => {
        clearReleaseTimer()
        draggingRef.current = true
        momentumRef.current = false
        setHolding(true)
      },
      onScrollEndDrag: () => {
        draggingRef.current = false
        if (!momentumRef.current) {
          scheduleRelease()
        }
      },
      onMomentumScrollBegin: () => {
        clearReleaseTimer()
        momentumRef.current = true
        setHolding(true)
      },
      onMomentumScrollEnd: () => {
        momentumRef.current = false
        if (!draggingRef.current) {
          scheduleRelease()
        }
      },
      onTouchStart: () => {
        // Android tap-to-stop interrupts fling without firing onMomentumScrollEnd.
        if (momentumRef.current && !draggingRef.current) {
          momentumRef.current = false
          scheduleRelease()
        }
      },
      onTouchCancel: () => {
        if (draggingRef.current) {
          draggingRef.current = false
          if (!momentumRef.current) {
            scheduleRelease()
          }
        }
      }
    }
  }, [])

  return { holding: active && holding, scrollProps }
}

/** While held, keep existing positions, drop departed rows, and insert arrivals at their live positions (same as desktop `held-order.ts`). */
function mergeHeldOrder(held: string[], next: readonly string[]): string[] {
  const positions = new Map<string, number>()
  next.forEach((id, index) => positions.set(id, index))
  const kept = held.filter((id) => positions.has(id))
  if (kept.length === held.length && kept.length === next.length) {
    return held
  }
  const heldIds = new Set(held)
  if (positions.size !== next.length || heldIds.size !== held.length) {
    next.forEach((id, index) => {
      if (!heldIds.has(id)) {
        kept.splice(index === 0 ? 0 : kept.indexOf(next[index - 1]) + 1, 0, id)
      }
    })
    return kept.length === held.length && kept.every((id, index) => id === held[index])
      ? held
      : kept
  }

  const merged: string[] = []
  const appendArrivals = (start: number): void => {
    for (let i = start; i < next.length && !heldIds.has(next[i]); i++) {
      merged.push(next[i])
    }
  }
  appendArrivals(0)
  for (const id of kept) {
    merged.push(id)
    const position = positions.get(id)
    if (position !== undefined) {
      appendArrivals(position + 1)
    }
  }
  return merged
}

/**
 * Keep items in their held visual order while `holdOrder` is true, while still reflecting
 * fresh item content, removing departed items, and inserting newly arrived items at their live positions.
 */
export function useHeldListOrder<T>(
  items: readonly T[],
  getKey: (item: T) => string,
  holdOrder: boolean
): readonly T[] {
  const [heldKeys, setHeldKeys] = useState<string[] | null>(null)
  const liveKeys = useMemo(() => items.map(getKey), [items, getKey])
  const nextHeldKeys = useMemo(
    () => (holdOrder ? (heldKeys === null ? liveKeys : mergeHeldOrder(heldKeys, liveKeys)) : null),
    [holdOrder, heldKeys, liveKeys]
  )

  if (nextHeldKeys !== heldKeys) {
    setHeldKeys(nextHeldKeys)
  }

  return useMemo(() => {
    if (nextHeldKeys === null) {
      return items
    }
    if (
      nextHeldKeys.length === liveKeys.length &&
      nextHeldKeys.every((key, index) => key === liveKeys[index])
    ) {
      return items
    }
    const byKey = new Map<string, T>()
    for (const item of items) {
      byKey.set(getKey(item), item)
    }
    const ordered: T[] = []
    for (const key of nextHeldKeys) {
      const item = byKey.get(key)
      if (item !== undefined) {
        ordered.push(item)
      }
    }
    return ordered
  }, [items, getKey, liveKeys, nextHeldKeys])
}
