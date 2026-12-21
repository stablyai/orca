// @vitest-environment happy-dom
import { renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useTabStripFrame } from './use-tab-strip-frame'

afterEach(() => {
  vi.useRealTimers()
})

it('keeps a replacement frame and its follow-up under the original cleanup', () => {
  vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] })
  const { result, unmount } = renderHook(useTabStripFrame)
  const schedule = result.current
  const phases: string[] = []
  const cancel = schedule(() => phases.push('superseded'))
  schedule(() => {
    phases.push('release')
    schedule(() => phases.push('measure'))
  })

  vi.advanceTimersToNextFrame()
  cancel()
  unmount()
  vi.advanceTimersToNextFrame()

  expect(phases).toEqual(['release'])
})
