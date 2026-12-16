// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { expect, it } from 'vitest'
import { useHostedReviewWriteLock } from './use-hosted-review-write-lock'

it('admits one write at a time, even before React commits the first', () => {
  const { result } = renderHook(() => useHostedReviewWriteLock())
  let first = false
  let second = true
  act(() => {
    // Both takes run in one handler tick, before any re-render.
    first = result.current.take()
    second = result.current.take()
  })
  expect([first, second, result.current.writing]).toEqual([true, false, true])
  act(() => result.current.release())
  expect(result.current.writing).toBe(false)
  expect(result.current.isHeld()).toBe(false)
})
