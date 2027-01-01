import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createHostedReviewWriteLockStore,
  resetHostedReviewWriteLockStore,
  useHostedReviewWriteLock,
  type HostedReviewWriteLock
} from './use-hosted-review-write-lock'
import {
  ClosedReviewActions,
  DraftReviewActions,
  isHostedReviewWriteBusy
} from './HostedReviewStateActions'

afterEach(resetHostedReviewWriteLockStore)

const readHookLock = (reviewKey: string): HostedReviewWriteLock => {
  let lock!: HostedReviewWriteLock
  const Probe = () => ((lock = useHostedReviewWriteLock(reviewKey)), null)
  renderToStaticMarkup(React.createElement(Probe))
  return lock
}

describe('useHostedReviewWriteLock and state action busy checks', () => {
  it('shares admission and busy state across mounts and isolates keys with per-key listeners', () => {
    const store = createHostedReviewWriteLockStore()
    const [onA, onB] = [vi.fn(), vi.fn()]
    const stopA = store.onKeyChange('local::wt::github::42', onA)
    const stopB = store.onKeyChange('runtime:env-1::wt::github::42', onB)
    expect([
      store.take('local::wt::github::42'),
      store.take('local::wt::github::42'),
      store.take('runtime:env-1::wt::github::42')
    ]).toEqual([true, false, true])
    expect([onA.mock.calls.length, onB.mock.calls.length]).toEqual([1, 1])
    stopA()
    stopB()

    const key = 'host::wt::github::42'
    const [ownerA, ownerB, other] = [
      readHookLock(key),
      readHookLock(key),
      readHookLock('host::wt::github::99')
    ]
    expect([ownerA.take(), ownerA.take(), ownerB.take()]).toEqual([true, false, false])
    expect([readHookLock(key).writing, other.take()]).toEqual([true, true])
    ownerA.release()
    expect([readHookLock(key).writing, ownerB.take(), readHookLock(key).writing]).toEqual([
      false,
      true,
      true
    ])
  })

  it('keeps Draft Ready/Close and Closed Reopen disabled during slow post-write refresh', () => {
    expect([
      isHostedReviewWriteBusy({ readying: false, stateUpdating: null, writing: true }),
      isHostedReviewWriteBusy({ readying: false, stateUpdating: null, writing: false })
    ]).toEqual([true, false])
    const noop = () => {}
    const draftHtml = renderToStaticMarkup(
      React.createElement(DraftReviewActions, {
        shortLabel: 'PR',
        reviewLabel: 'pull request',
        isGitLab: false,
        readying: false,
        stateUpdating: null,
        writing: true,
        actionError: null,
        onMarkReadyForReview: noop,
        onCloseReview: noop
      })
    )
    expect(draftHtml.match(/disabled=""/g)?.length).toBe(2)
    const closed = (writing: boolean) =>
      renderToStaticMarkup(
        React.createElement(ClosedReviewActions, {
          shortLabel: 'MR',
          stateUpdating: null,
          writing,
          actionError: null,
          onReopenReview: noop
        })
      )
    expect(closed(true)).toContain('disabled=""')
    expect(closed(false)).not.toContain('disabled=""')
  })
})
