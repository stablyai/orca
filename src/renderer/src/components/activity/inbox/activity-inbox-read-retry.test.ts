// @vitest-environment happy-dom

import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ACTIVITY_INBOX_READ_RETRY_MS, useBoundedReadRetry } from './activity-inbox-read-retry'

type Props = { enabled: boolean; failed: boolean }

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

function render(retry: () => void) {
  return renderHook(
    ({ enabled, failed }: Props) => useBoundedReadRetry(enabled, failed, !failed, retry),
    { initialProps: { enabled: true, failed: true } }
  )
}

it('tries again after a failed read while enabled', () => {
  const retry = vi.fn()
  render(retry)
  vi.advanceTimersByTime(ACTIVITY_INBOX_READ_RETRY_MS[0])
  expect(retry).toHaveBeenCalledTimes(1)
})

it('drops an armed try once the reader is no longer enabled', () => {
  const retry = vi.fn()
  const view = render(retry)
  view.rerender({ enabled: false, failed: true })
  vi.advanceTimersByTime(ACTIVITY_INBOX_READ_RETRY_MS.at(-1)! * 2)
  expect(retry).not.toHaveBeenCalled()
})
