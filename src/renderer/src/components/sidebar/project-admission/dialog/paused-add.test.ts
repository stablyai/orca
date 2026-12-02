import { describe, expect, it } from 'vitest'
import { holdPausedAdd, resetKeepingPausedAdd, type PausedAddRef } from './paused-add'

function flow() {
  const genRef = { current: 0 }
  const paused: PausedAddRef = { current: null }
  const startAdd = (): number => ++genRef.current
  return { genRef, paused, startAdd }
}

describe('paused add', () => {
  it('stays current when closing the add dialog resets the flow', () => {
    const { genRef, paused, startAdd } = flow()
    const isCurrentAdd = holdPausedAdd(paused, genRef, startAdd())

    resetKeepingPausedAdd(paused, genRef)
    resetKeepingPausedAdd(paused, genRef)

    expect(isCurrentAdd()).toBe(true)
  })

  it('is cancelled by a newer add, even one followed by a reset', () => {
    const { genRef, paused, startAdd } = flow()
    const isCurrentAdd = holdPausedAdd(paused, genRef, startAdd())

    startAdd()
    resetKeepingPausedAdd(paused, genRef)

    expect(isCurrentAdd()).toBe(false)
  })

  it('is cancelled by a newer paused add', () => {
    const { genRef, paused, startAdd } = flow()
    const first = holdPausedAdd(paused, genRef, startAdd())
    const second = holdPausedAdd(paused, genRef, startAdd())

    expect(first()).toBe(false)
    expect(second()).toBe(true)
  })
})
