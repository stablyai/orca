// @vitest-environment happy-dom
/**
 * Performance contract for field-keyed useAppStore selector dispatch.
 * Guards against reverting to O(all mounted subscribers) selector fanout on unrelated writes.
 */
import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { useAppStore } from './index'
import { useShallow } from './shallow'

describe('useAppStore field-keyed selector dispatch performance contract', () => {
  const initialState = useAppStore.getInitialState()

  afterEach(() => {
    useAppStore.setState(initialState, true)
  })

  it('evaluates zero unrelated selectors when an unrelated top-level field changes', () => {
    let unrelatedEvaluations = 0
    let shallowUnrelatedEvaluations = 0
    let matchingEvaluations = 0

    const hooks = [
      renderHook(() =>
        useAppStore((s) => {
          unrelatedEvaluations += 1
          return s.activeRepoId
        })
      ),
      renderHook(() =>
        useAppStore(
          useShallow((s) => {
            shallowUnrelatedEvaluations += 1
            return { repo: s.activeRepoId, worktree: s.activeWorktreeId }
          })
        )
      ),
      renderHook(() =>
        useAppStore((s) => {
          matchingEvaluations += 1
          return s.sortEpoch
        })
      )
    ]

    try {
      unrelatedEvaluations = 0
      shallowUnrelatedEvaluations = 0
      matchingEvaluations = 0

      // 20 writes to sortEpoch must never re-run activeRepoId/activeWorktreeId selectors.
      for (let i = 1; i <= 20; i += 1) {
        act(() => {
          useAppStore.setState({ sortEpoch: initialState.sortEpoch + i })
        })
      }

      expect(unrelatedEvaluations).toBe(0)
      expect(shallowUnrelatedEvaluations).toBe(0)
      expect(matchingEvaluations).toBeGreaterThan(0)
    } finally {
      for (const hook of hooks) {
        hook.unmount()
      }
    }
  })

  it('prunes old branch keys after a conditional selector switches branches', () => {
    let evalCount = 0
    const hook = renderHook(() =>
      useAppStore((s) => {
        evalCount += 1
        return s.sidebarOpen ? s.activeRepoId : s.activeWorktreeId
      })
    )

    try {
      // Ensure we start on sidebarOpen === true branch (watching sidebarOpen + activeRepoId).
      act(() => {
        useAppStore.setState({ sidebarOpen: true })
      })
      // Switch to sidebarOpen === false branch (now watching sidebarOpen + activeWorktreeId).
      act(() => {
        useAppStore.setState({ sidebarOpen: false })
      })

      evalCount = 0
      // Mutating activeRepoId (old branch) must trigger zero evaluations.
      act(() => {
        useAppStore.setState({ activeRepoId: 'repo-after-branch-switch' })
      })
      expect(evalCount).toBe(0)

      // Mutating activeWorktreeId (active branch) must still wake up the hook.
      act(() => {
        useAppStore.setState({ activeWorktreeId: 'wt-active-branch' })
      })
      expect(evalCount).toBeGreaterThan(0)
      expect(hook.result.current).toBe('wt-active-branch')
    } finally {
      hook.unmount()
    }
  })
})
