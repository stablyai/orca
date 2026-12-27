import { describe, expect, it, vi } from 'vitest'

vi.mock('react-native', () => ({
  AppState: { currentState: 'active', addEventListener: () => ({ remove: () => {} }) }
}))

import {
  INITIAL_ORDER_HOLD_SIGNALS,
  isOrderHoldActive,
  isOrderHoldScrolling,
  nextHeldKeysSnapshot,
  reconcileHeldOrder,
  transitionOrderHoldSignals
} from './use-list-order-hold'

type Row = { id: string; text: string }
const keyOf = (row: Row) => row.id

describe('list order hold reconciliation', () => {
  it('returns the live array reference unchanged when unlocked', () => {
    const items: Row[] = [
      { id: 'b', text: 'B' },
      { id: 'a', text: 'A' }
    ]
    expect(reconcileHeldOrder(items, keyOf, null)).toBe(items)
    expect(nextHeldKeysSnapshot(['a', 'b'], items, keyOf, false)).toBeNull()
  })

  it('freezes existing item order while still surfacing live content updates', () => {
    const initial: Row[] = [
      { id: 'a', text: 'A1' },
      { id: 'b', text: 'B1' },
      { id: 'c', text: 'C1' }
    ]
    const held = nextHeldKeysSnapshot(null, initial, keyOf, true)
    expect(held).toEqual(['a', 'b', 'c'])

    const reordered: Row[] = [
      { id: 'c', text: 'C2' },
      { id: 'a', text: 'A2' },
      { id: 'b', text: 'B2' }
    ]
    const nextHeld = nextHeldKeysSnapshot(held, reordered, keyOf, true)
    expect(nextHeld).toBe(held)
    expect(reconcileHeldOrder(reordered, keyOf, nextHeld)).toEqual([
      { id: 'a', text: 'A2' },
      { id: 'b', text: 'B2' },
      { id: 'c', text: 'C2' }
    ])
  })

  it('drops vanished items without reclaiming their old slot if they return later', () => {
    const initial: Row[] = [
      { id: 'a', text: 'A1' },
      { id: 'b', text: 'B1' },
      { id: 'c', text: 'C1' }
    ]
    const held1 = nextHeldKeysSnapshot(null, initial, keyOf, true)

    const withoutB: Row[] = [
      { id: 'c', text: 'C2' },
      { id: 'a', text: 'A2' }
    ]
    const held2 = nextHeldKeysSnapshot(held1, withoutB, keyOf, true)
    expect(held2).toEqual(['a', 'c'])
    expect(reconcileHeldOrder(withoutB, keyOf, held2)).toEqual([
      { id: 'a', text: 'A2' },
      { id: 'c', text: 'C2' }
    ])

    const bReturned: Row[] = [
      { id: 'b', text: 'B3' },
      { id: 'c', text: 'C3' },
      { id: 'a', text: 'A3' }
    ]
    const held3 = nextHeldKeysSnapshot(held2, bReturned, keyOf, true)
    expect(held3).toEqual(['a', 'c', 'b'])
    expect(reconcileHeldOrder(bReturned, keyOf, held3)).toEqual([
      { id: 'a', text: 'A3' },
      { id: 'c', text: 'C3' },
      { id: 'b', text: 'B3' }
    ])
  })

  it('appends newly arrived items at the tail without shifting existing rows', () => {
    const initial: Row[] = [
      { id: 'a', text: 'A1' },
      { id: 'b', text: 'B1' }
    ]
    const held1 = nextHeldKeysSnapshot(null, initial, keyOf, true)

    const withNewTop: Row[] = [
      { id: 'd', text: 'D1' },
      { id: 'b', text: 'B2' },
      { id: 'c', text: 'C1' },
      { id: 'a', text: 'A2' }
    ]
    const held2 = nextHeldKeysSnapshot(held1, withNewTop, keyOf, true)
    expect(held2).toEqual(['a', 'b', 'd', 'c'])
    expect(reconcileHeldOrder(withNewTop, keyOf, held2)).toEqual([
      { id: 'a', text: 'A2' },
      { id: 'b', text: 'B2' },
      { id: 'd', text: 'D1' },
      { id: 'c', text: 'C1' }
    ])
  })

  it('releases cleanly back to live order once the hold ends', () => {
    const initial: Row[] = [
      { id: 'a', text: 'A1' },
      { id: 'b', text: 'B1' }
    ]
    const held = nextHeldKeysSnapshot(null, initial, keyOf, true)
    const liveReordered: Row[] = [
      { id: 'b', text: 'B2' },
      { id: 'a', text: 'A2' }
    ]

    expect(reconcileHeldOrder(liveReordered, keyOf, held).map((r) => r.id)).toEqual(['a', 'b'])

    const released = nextHeldKeysSnapshot(held, liveReordered, keyOf, false)
    expect(released).toBeNull()
    expect(reconcileHeldOrder(liveReordered, keyOf, released)).toBe(liveReordered)
  })
})

describe('order hold signal state machine', () => {
  it('releases momentum on tap-to-stop while preserving the tail hold until tailTimeout', () => {
    let state = INITIAL_ORDER_HOLD_SIGNALS
    state = transitionOrderHoldSignals(state, 'dragStart')
    state = transitionOrderHoldSignals(state, 'dragEnd')
    state = transitionOrderHoldSignals(state, 'momentumStart')
    expect(isOrderHoldScrolling(state)).toBe(true)

    // Android tap-to-stop cancels momentum without firing onMomentumScrollEnd.
    state = transitionOrderHoldSignals(state, 'touchStart')
    expect(isOrderHoldScrolling(state)).toBe(false)
    expect(isOrderHoldActive(true, state)).toBe(true)

    state = transitionOrderHoldSignals(state, 'tailTimeout')
    expect(isOrderHoldActive(true, state)).toBe(false)
  })

  it('recovers via safety watchdogs and touchCancel when end callbacks are dropped', () => {
    let dragState = transitionOrderHoldSignals(INITIAL_ORDER_HOLD_SIGNALS, 'dragStart')
    dragState = transitionOrderHoldSignals(dragState, 'touchCancel')
    expect(isOrderHoldScrolling(dragState)).toBe(false)
    dragState = transitionOrderHoldSignals(dragState, 'tailTimeout')
    expect(isOrderHoldActive(true, dragState)).toBe(false)

    let missedDrag = transitionOrderHoldSignals(INITIAL_ORDER_HOLD_SIGNALS, 'dragStart')
    missedDrag = transitionOrderHoldSignals(missedDrag, 'dragTimeout')
    expect(isOrderHoldScrolling(missedDrag)).toBe(false)
    missedDrag = transitionOrderHoldSignals(missedDrag, 'tailTimeout')
    expect(isOrderHoldActive(true, missedDrag)).toBe(false)

    let missedMomentum = transitionOrderHoldSignals(INITIAL_ORDER_HOLD_SIGNALS, 'momentumStart')
    missedMomentum = transitionOrderHoldSignals(missedMomentum, 'momentumTimeout')
    expect(isOrderHoldScrolling(missedMomentum)).toBe(false)
    missedMomentum = transitionOrderHoldSignals(missedMomentum, 'tailTimeout')
    expect(isOrderHoldActive(true, missedMomentum)).toBe(false)
  })

  it('clears stale scroll state on backgrounding so foreground resume releases after resumeTimeout', () => {
    let state = transitionOrderHoldSignals(INITIAL_ORDER_HOLD_SIGNALS, 'dragStart')
    state = transitionOrderHoldSignals(state, 'momentumStart')
    state = transitionOrderHoldSignals(state, 'appBackground')
    expect(isOrderHoldScrolling(state)).toBe(false)
    expect(isOrderHoldActive(true, state)).toBe(false)

    state = transitionOrderHoldSignals(state, 'appResume')
    expect(isOrderHoldActive(true, state)).toBe(true)

    state = transitionOrderHoldSignals(state, 'resumeTimeout')
    expect(isOrderHoldActive(true, state)).toBe(false)
  })
})
