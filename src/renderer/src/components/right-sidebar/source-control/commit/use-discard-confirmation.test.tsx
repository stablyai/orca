// @vitest-environment happy-dom
import { act } from 'react'
import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SourceControlBulkOperation } from './use-bulk-actions'
import { useSourceControlDiscardConfirmation } from './use-discard-confirmation'

vi.mock('../panel/worktree-scope', () => ({
  sourceControlConnectionId: () => undefined,
  useSourceControlScope: () => null
}))

afterEach(cleanup)

function deferred<T = void>() {
  let resolve: (value: T) => void = () => {}
  let reject: (error: unknown) => void = () => {}
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function trackedBulkOperation() {
  let current = 0
  let busy = false
  let selectionClears = 0
  const operation: SourceControlBulkOperation = {
    begin: () => {
      const token = ++current
      busy = true
      return token
    },
    finish: (token) => {
      if (current === token) {
        busy = false
      }
    },
    clearSelection: (token) => {
      if (current === token) {
        selectionClears += 1
      }
    }
  }
  return {
    operation,
    get busy() {
      return busy
    },
    get selectionClears() {
      return selectionClears
    }
  }
}

const ENTRY = { area: 'unstaged' as const, status: 'modified' as const, path: 'a.ts' }

function setupDiscard(discardMany = vi.fn(async () => ({ refused: [] }))) {
  const tracker = trackedBulkOperation()
  const refreshDone = deferred()
  const refreshActiveGitStatusAfterMutation = vi.fn(async () => {
    refreshDone.resolve()
  })
  const { result } = renderHook(() =>
    useSourceControlDiscardConfirmation({
      activeRepoTarget: { kind: 'local' },
      activeWorktreeId: 'wt-a',
      worktreePath: '/repo/a',
      grouped: { staged: [], unstaged: [ENTRY], untracked: [] },
      isExecutingBulk: false,
      bulkOperation: tracker.operation,
      discardMany,
      discardSingle: vi.fn(async () => {}),
      refreshActiveGitStatusAfterMutation
    })
  )
  return { tracker, result, refreshDone, refreshActiveGitStatusAfterMutation }
}

describe('useSourceControlDiscardConfirmation', () => {
  it('keeps a newer worktree busy state and selection when an older discard finishes', async () => {
    const discard = deferred<{ refused: [] }>()
    const discardMany = vi.fn(() => discard.promise)
    const { tracker, result, refreshDone } = setupDiscard(discardMany)

    act(() => result.current.requestDiscardAllInArea('unstaged'))
    act(() => result.current.confirmPendingDiscard())
    expect(tracker.busy).toBe(true)

    tracker.operation.begin()
    await act(async () => {
      discard.resolve({ refused: [] })
      await refreshDone.promise
    })
    await act(async () => {
      await Promise.resolve()
    })

    expect(tracker.busy).toBe(true)
    expect(tracker.selectionClears).toBe(0)
  })

  it('clears selection and busy state for the current discard', async () => {
    const discard = deferred<{ refused: [] }>()
    const discardMany = vi.fn(() => discard.promise)
    const { tracker, result, refreshDone } = setupDiscard(discardMany)

    act(() => result.current.requestDiscardAllInArea('unstaged'))
    act(() => result.current.confirmPendingDiscard())
    await act(async () => {
      discard.resolve({ refused: [] })
      await refreshDone.promise
    })
    await act(async () => {
      await Promise.resolve()
    })

    expect(tracker.busy).toBe(false)
    expect(tracker.selectionClears).toBe(1)
  })
})
