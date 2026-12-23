import { describe, expect, it } from 'vitest'
import {
  advanceTaskPageQuietRevalidateScope,
  isTaskPageQuietRevalidateQueryCurrent,
  isTaskPageQuietRevalidateRunCurrent,
  type TaskPageQuietRevalidateScope
} from './task-page-github-work-item-quiet-revalidate'

describe('task-page quiet revalidate scope', () => {
  it('rejects stale-route writes while still allowing trailing drains for the same mutation query', () => {
    const initial: TaskPageQuietRevalidateScope = {
      queryKey: 'query:ab',
      routingKey: 'repo-a\0repo-b',
      generation: 0
    }

    // Routing-only change advances generation so an in-flight run from the old route cannot write back.
    const rerouted = advanceTaskPageQuietRevalidateScope(initial, 'query:ab', 'repo-a')
    expect(rerouted.generation).toBe(1)
    expect(
      isTaskPageQuietRevalidateRunCurrent(
        rerouted,
        'query:ab',
        initial.generation,
        0,
        0,
        initial.routingKey
      )
    ).toBe(false)
    // Shared trailing work for the same mutation query must still drain under the new routing.
    expect(isTaskPageQuietRevalidateQueryCurrent(rerouted, 'query:ab')).toBe(true)

    // Switching the mutation query itself stops both stale writes and trailing drains.
    const switchedQuery = advanceTaskPageQuietRevalidateScope(rerouted, 'query:c', 'repo-c')
    expect(switchedQuery.generation).toBe(2)
    expect(isTaskPageQuietRevalidateQueryCurrent(switchedQuery, 'query:ab')).toBe(false)
  })
})
