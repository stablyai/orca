import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const rendered = vi.hoisted((): { received: number[] } => ({ received: [] }))

vi.mock('sonner', () => ({
  toast: {
    loading: (_title: string, options: { description: { props: { received: number } } }) =>
      rendered.received.push(options.description.props.received),
    dismiss: () => {}
  }
}))

import { showDownloadProgressToast } from './download-progress-toast'

beforeEach(() => {
  rendered.received = []
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

it('keeps showing new byte counts after the wall clock is set back', () => {
  const start = Date.parse('2026-12-01T12:00:00Z')
  vi.setSystemTime(start)
  const progress = showDownloadProgressToast('big.bin', new Promise(() => {}))
  vi.advanceTimersByTime(200)
  progress.update(1_000)
  expect(rendered.received.at(-1)).toBe(1_000)

  vi.setSystemTime(start - 60_000)
  for (let received = 2_000; received <= 10_000; received += 1_000) {
    vi.advanceTimersByTime(200)
    progress.update(received)
  }

  expect(rendered.received.at(-1)).toBe(10_000)
  progress.close()
})
