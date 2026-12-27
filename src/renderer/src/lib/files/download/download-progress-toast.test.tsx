import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

type DescriptionElement = React.ReactElement<{ received: number }>

const rendered = vi.hoisted(
  (): { received: number[]; description: DescriptionElement | null; cancel: () => void } => ({
    received: [],
    description: null,
    cancel: () => {}
  })
)

vi.mock('sonner', () => ({
  toast: {
    loading: (
      _title: string,
      options: { description: DescriptionElement; action: { onClick: () => void } }
    ) => {
      rendered.received.push(options.description.props.received)
      rendered.description = options.description
      rendered.cancel = options.action.onClick
    },
    dismiss: () => {}
  }
}))

import { showDownloadProgressToast } from './download-progress-toast'

const MB = 1024 * 1024

function shownText(): string {
  return renderToStaticMarkup(rendered.description).replace(/<[^>]*>/g, '|')
}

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
  vi.advanceTimersByTime(200)

  expect(rendered.received.at(-1)).toBe(10_000)
  progress.close()
})

it('shows speed, elapsed time and time remaining', async () => {
  const progress = showDownloadProgressToast('big.bin', Promise.resolve(100 * MB))
  await vi.advanceTimersByTimeAsync(0)
  for (let second = 1; second <= 20; second += 1) {
    vi.advanceTimersByTime(1_000)
    progress.update(second * MB)
  }
  vi.advanceTimersByTime(200)

  expect(shownText()).toContain('20.0 MB / 100 MB · 1.00 MB/s')
  expect(shownText()).toContain('20s elapsed · ~2m remaining')
  progress.close()
})

it('leaves out the time remaining when the size is unknown', async () => {
  const progress = showDownloadProgressToast('big.bin', Promise.resolve(null))
  await vi.advanceTimersByTimeAsync(2_000)
  progress.update(2 * MB)
  vi.advanceTimersByTime(200)

  expect(shownText()).toContain('2.00 MB · 1.00 MB/s')
  expect(shownText()).not.toContain('remaining')
  progress.close()
})

it('says when no data has arrived for a while and recovers on the next chunk', async () => {
  const progress = showDownloadProgressToast('big.bin', Promise.resolve(100 * MB))
  await vi.advanceTimersByTimeAsync(2_000)
  progress.update(2 * MB)
  vi.advanceTimersByTime(14_000)
  expect(shownText()).not.toContain('No data')

  vi.advanceTimersByTime(2_000)
  expect(shownText()).toContain('18s elapsed · No data for 16s')
  expect(shownText()).not.toContain('MB/s')

  progress.update(3 * MB)
  vi.advanceTimersByTime(200)
  expect(shownText()).not.toContain('No data')
  expect(shownText()).toContain('remaining')
  progress.close()
})

it.each(['close', 'cancel'] as const)('stops the clock on %s', (ending) => {
  const progress = showDownloadProgressToast('big.bin', new Promise(() => {}))
  if (ending === 'close') {
    progress.close()
  } else {
    rendered.cancel()
  }
  expect(vi.getTimerCount()).toBe(0)
})
