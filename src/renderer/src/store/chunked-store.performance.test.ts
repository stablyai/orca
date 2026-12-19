/**
 * Performance contract for PR #65512 (chunked copy-on-write useAppStore + explicit subscribeKeys).
 * Guards no-op partial write suppression and zero unrelated wakeups on explicit key-scoped listeners.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { useAppStore } from './index'

describe('useAppStore chunked store performance contract', () => {
  const initialState = useAppStore.getInitialState()

  afterEach(() => {
    useAppStore.setState(initialState, true)
  })

  it('wakes zero unrelated subscribeKeys listeners on sortEpoch writes and skips no-op writes', () => {
    let unrelatedWakes = 0
    let matchingWakes = 0
    let wildcardWakes = 0

    const unsubUnrelated = useAppStore.subscribeKeys(['activeRepoId', 'activeWorktreeId'], () => {
      unrelatedWakes += 1
    })
    const unsubMatching = useAppStore.subscribeKeys(['sortEpoch'], () => {
      matchingWakes += 1
    })
    const unsubWildcard = useAppStore.subscribe(() => {
      wildcardWakes += 1
    })

    try {
      const baseEpoch = useAppStore.getState().sortEpoch
      for (let i = 1; i <= 50; i += 1) {
        useAppStore.setState({ sortEpoch: baseEpoch + i })
      }
      expect(unrelatedWakes).toBe(0)
      expect(matchingWakes).toBe(50)

      // No-op partial writes must emit zero notifications and keep snapshot identity.
      const beforeNoop = useAppStore.getState()
      const currentEpoch = beforeNoop.sortEpoch
      wildcardWakes = 0
      matchingWakes = 0
      for (let i = 0; i < 20; i += 1) {
        useAppStore.setState({ sortEpoch: currentEpoch })
      }
      expect(useAppStore.getState()).toBe(beforeNoop)
      expect(wildcardWakes).toBe(0)
      expect(matchingWakes).toBe(0)

      // Matching key write wakes the key-scoped listener once.
      useAppStore.setState({ activeRepoId: 'repo-perf-contract' })
      expect(unrelatedWakes).toBe(1)
    } finally {
      unsubUnrelated()
      unsubMatching()
      unsubWildcard()
    }
  })
})
