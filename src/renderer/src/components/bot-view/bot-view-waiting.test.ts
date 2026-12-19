import { describe, expect, it } from 'vitest'
import { nextWaitingAfter } from './bot-view-waiting'

const asks = (...keys: string[]) => keys.map((key) => ({ key }))

describe('nextWaitingAfter', () => {
  it('moves to the ask after the answered one, wrapping around', () => {
    expect(nextWaitingAfter(asks('a', 'b', 'c'), 'b', 1)?.key).toBe('c')
    expect(nextWaitingAfter(asks('a', 'b', 'c'), 'c', 2)?.key).toBe('a')
  })

  it('keeps its place when the answered ask has already left the order', () => {
    // Writer's item, Launch's question (answered, now gone), Launch's item.
    expect(nextWaitingAfter(asks('writer', 'launch-item'), 'launch-chat', 1)?.key).toBe(
      'launch-item'
    )
    expect(nextWaitingAfter(asks('writer'), 'launch-chat', 1)?.key).toBe('writer')
  })

  it('has nothing to move to once the answered ask was the last', () => {
    expect(nextWaitingAfter(asks('a'), 'a', 0)).toBeNull()
    expect(nextWaitingAfter(asks(), 'a', 0)).toBeNull()
  })
})
