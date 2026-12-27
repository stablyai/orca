import { useCallback, useEffect, useMemo, useReducer, useState } from 'react'
import { AppState } from 'react-native'

// Tail hold after scrolling stops so a tap right after a fling never hits a shifted row.
const ORDER_HOLD_SCROLL_TAIL_MS = 800
// Hold window after returning from background while fresh server payloads settle.
const ORDER_HOLD_APP_RESUME_MS = 2_000
// Bounded safety caps in case a platform gesture swallows an end callback (e.g. Android ACTION_CANCEL
// skipping onScrollEndDrag or tap-to-stop fling cancelling momentum without onMomentumScrollEnd).
const ORDER_HOLD_MAX_DRAG_MS = 10_000
const ORDER_HOLD_MAX_MOMENTUM_MS = 4_000

export type OrderHoldSignals = Readonly<{
  dragToken: number
  momentumToken: number
  scrollTailActive: boolean
  resumeHoldToken: number
}>

export type OrderHoldEvent =
  | 'dragStart'
  | 'dragEnd'
  | 'touchStart'
  | 'touchCancel'
  | 'dragTimeout'
  | 'momentumStart'
  | 'momentumEnd'
  | 'momentumTimeout'
  | 'tailTimeout'
  | 'appBackground'
  | 'appResume'
  | 'resumeTimeout'
  | 'deactivate'

export const INITIAL_ORDER_HOLD_SIGNALS: OrderHoldSignals = {
  dragToken: 0,
  momentumToken: 0,
  scrollTailActive: false,
  resumeHoldToken: 0
}

export function isOrderHoldScrolling(signals: OrderHoldSignals): boolean {
  return signals.dragToken > 0 || signals.momentumToken > 0
}

export function isOrderHoldActive(active: boolean, signals: OrderHoldSignals): boolean {
  return (
    active &&
    (isOrderHoldScrolling(signals) || signals.scrollTailActive || signals.resumeHoldToken > 0)
  )
}

/**
 * Pure state machine for scroll/resume order-hold signals.
 * Guarantees every hold path is bounded and clears stale scroll state on backgrounding or tap-to-stop.
 */
export function transitionOrderHoldSignals(
  state: OrderHoldSignals,
  event: OrderHoldEvent
): OrderHoldSignals {
  switch (event) {
    case 'dragStart':
      return {
        ...state,
        dragToken: state.dragToken + 1,
        momentumToken: 0,
        scrollTailActive: true
      }
    case 'dragEnd':
    case 'touchCancel':
    case 'dragTimeout':
      if (state.dragToken === 0) {
        return state
      }
      return {
        ...state,
        dragToken: 0
      }
    case 'touchStart':
      // Touching a decelerating list stops momentum (and Android cancels momentum without firing
      // onMomentumScrollEnd); release momentum while preserving scrollTailActive to protect the tap.
      if (state.momentumToken === 0) {
        return state
      }
      return {
        ...state,
        momentumToken: 0,
        scrollTailActive: true
      }
    case 'momentumStart':
      return {
        ...state,
        momentumToken: state.momentumToken + 1,
        scrollTailActive: true
      }
    case 'momentumEnd':
    case 'momentumTimeout':
      if (state.momentumToken === 0) {
        return state
      }
      return {
        ...state,
        momentumToken: 0
      }
    case 'tailTimeout':
      if (!state.scrollTailActive || isOrderHoldScrolling(state)) {
        return state
      }
      return {
        ...state,
        scrollTailActive: false
      }
    case 'appBackground':
    case 'deactivate':
      if (
        state.dragToken === 0 &&
        state.momentumToken === 0 &&
        !state.scrollTailActive &&
        state.resumeHoldToken === 0
      ) {
        return state
      }
      return INITIAL_ORDER_HOLD_SIGNALS
    case 'appResume':
      return {
        dragToken: 0,
        momentumToken: 0,
        scrollTailActive: false,
        resumeHoldToken: state.resumeHoldToken + 1
      }
    case 'resumeTimeout':
      if (state.resumeHoldToken === 0) {
        return state
      }
      return {
        ...state,
        resumeHoldToken: 0
      }
  }
}

function stringArraysEqual(a: readonly string[] | null, b: readonly string[] | null): boolean {
  if (a === b) {
    return true
  }
  if (!a || !b || a.length !== b.length) {
    return false
  }
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) {
      return false
    }
  }
  return true
}

/**
 * Pure order reconciliation:
 * - When `heldKeys` is null (unlocked), returns `items` unchanged.
 * - When locked, preserves the relative order of surviving `heldKeys` while swapping in the latest
 *   item objects (so text/status updates remain live), drops disappeared items, and appends any
 *   newly arrived items to the tail until the hold releases.
 */
export function reconcileHeldOrder<T>(
  items: readonly T[],
  keyOf: (item: T) => string,
  heldKeys: readonly string[] | null
): readonly T[] {
  if (heldKeys === null || items.length === 0) {
    return items
  }
  const byKey = new Map<string, T>()
  for (const item of items) {
    const key = keyOf(item)
    if (!byKey.has(key)) {
      byKey.set(key, item)
    }
  }

  const ordered: T[] = []
  const emitted = new Set<string>()
  for (const key of heldKeys) {
    const current = byKey.get(key)
    if (current !== undefined && !emitted.has(key)) {
      ordered.push(current)
      emitted.add(key)
    }
  }
  for (const item of items) {
    const key = keyOf(item)
    if (!emitted.has(key)) {
      ordered.push(item)
      emitted.add(key)
    }
  }
  return ordered
}

/**
 * Computes the next held-key snapshot when `holding` is active or released.
 * Pruning vanished keys ensures disappeared rows do not claim stale slots, while appending new keys
 * keeps newly arriving rows stable at the tail for the remainder of the hold.
 */
export function nextHeldKeysSnapshot<T>(
  prevHeldKeys: readonly string[] | null,
  items: readonly T[],
  keyOf: (item: T) => string,
  holding: boolean
): readonly string[] | null {
  if (!holding) {
    return null
  }
  const currentKeys = items.map(keyOf)
  if (prevHeldKeys === null || prevHeldKeys.length === 0) {
    return currentKeys
  }
  const present = new Set(currentKeys)
  const next: string[] = []
  const seen = new Set<string>()
  for (const key of prevHeldKeys) {
    if (present.has(key) && !seen.has(key)) {
      next.push(key)
      seen.add(key)
    }
  }
  for (const key of currentKeys) {
    if (!seen.has(key)) {
      next.push(key)
      seen.add(key)
    }
  }
  return stringArraysEqual(prevHeldKeys, next) ? prevHeldKeys : next
}

/**
 * Tracks active ScrollView interaction (+800ms tail after drag/momentum ends) and a 2000ms window
 * after returning from background so lists can freeze relative row order while the user is reading
 * or about to tap. Includes bounded safety watchdogs and background resets so missed native end
 * callbacks can never leave a list wedged.
 */
export function useOrderHold(active: boolean) {
  const [signals, dispatch] = useReducer(transitionOrderHoldSignals, INITIAL_ORDER_HOLD_SIGNALS)

  const onScrollBeginDrag = useCallback(() => {
    dispatch('dragStart')
  }, [])

  const onScrollEndDrag = useCallback(() => {
    dispatch('dragEnd')
  }, [])

  const onTouchStart = useCallback(() => {
    dispatch('touchStart')
  }, [])

  const onTouchCancel = useCallback(() => {
    dispatch('touchCancel')
  }, [])

  const onMomentumScrollBegin = useCallback(() => {
    dispatch('momentumStart')
  }, [])

  const onMomentumScrollEnd = useCallback(() => {
    dispatch('momentumEnd')
  }, [])

  const scrolling = isOrderHoldScrolling(signals)

  useEffect(() => {
    if (!active || signals.dragToken === 0) {
      return undefined
    }
    const timer = setTimeout(() => {
      dispatch('dragTimeout')
    }, ORDER_HOLD_MAX_DRAG_MS)
    return () => clearTimeout(timer)
  }, [active, signals.dragToken])

  useEffect(() => {
    if (!active || signals.momentumToken === 0) {
      return undefined
    }
    const timer = setTimeout(() => {
      dispatch('momentumTimeout')
    }, ORDER_HOLD_MAX_MOMENTUM_MS)
    return () => clearTimeout(timer)
  }, [active, signals.momentumToken])

  useEffect(() => {
    if (!active || scrolling || !signals.scrollTailActive) {
      return undefined
    }
    const timer = setTimeout(() => {
      dispatch('tailTimeout')
    }, ORDER_HOLD_SCROLL_TAIL_MS)
    return () => clearTimeout(timer)
  }, [active, scrolling, signals.scrollTailActive])

  useEffect(() => {
    if (!active || signals.resumeHoldToken === 0) {
      return undefined
    }
    const timer = setTimeout(() => {
      dispatch('resumeTimeout')
    }, ORDER_HOLD_APP_RESUME_MS)
    return () => clearTimeout(timer)
  }, [active, signals.resumeHoldToken])

  useEffect(() => {
    if (!active) {
      dispatch('deactivate')
      return undefined
    }
    let prevAppState: string = AppState.currentState ?? 'active'
    const subscription = AppState.addEventListener('change', (nextState) => {
      const wasBackground = prevAppState !== 'active'
      prevAppState = nextState
      if (nextState !== 'active') {
        dispatch('appBackground')
      } else if (wasBackground) {
        dispatch('appResume')
      }
    })
    return () => {
      subscription.remove()
      dispatch('deactivate')
    }
  }, [active])

  const scrollProps = useMemo(
    () => ({
      onScrollBeginDrag,
      onScrollEndDrag,
      onTouchStart,
      onTouchCancel,
      onMomentumScrollBegin,
      onMomentumScrollEnd
    }),
    [
      onScrollBeginDrag,
      onScrollEndDrag,
      onTouchStart,
      onTouchCancel,
      onMomentumScrollBegin,
      onMomentumScrollEnd
    ]
  )

  return {
    holding: isOrderHoldActive(active, signals),
    scrollProps
  }
}

/**
 * Temporarily freezes relative row ordering while `holding` is true, keeping row content updates
 * live, dropping removed rows, and appending newly arrived rows to the tail until release.
 */
export function useHeldListOrder<T>(
  items: readonly T[],
  keyOf: (item: T) => string,
  holding: boolean
): readonly T[] {
  const [heldKeys, setHeldKeys] = useState<readonly string[] | null>(null)

  const computedHeldKeys = useMemo(
    () => nextHeldKeysSnapshot(heldKeys, items, keyOf, holding),
    [heldKeys, items, keyOf, holding]
  )

  if (!stringArraysEqual(heldKeys, computedHeldKeys)) {
    setHeldKeys(computedHeldKeys)
  }

  return useMemo(
    () => reconcileHeldOrder(items, keyOf, computedHeldKeys),
    [items, keyOf, computedHeldKeys]
  )
}
