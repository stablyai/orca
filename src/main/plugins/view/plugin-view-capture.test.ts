import { expect, test } from 'vitest'
import { withPaintingWhileHidden } from './plugin-view-capture'

function windowContents() {
  let throttled = true
  return {
    isDestroyed: () => false,
    getBackgroundThrottling: () => throttled,
    setBackgroundThrottling: (value: boolean) => {
      throttled = value
    }
  }
}

test('a screenshot owns its window until capture finishes, even on failure', async () => {
  const host = windowContents()
  const capture = (contents: typeof host) => withPaintingWhileHidden([contents], async () => 'png')
  const failure = new Error('capture failed')
  const pending = Promise.withResolvers<never>()
  const first = withPaintingWhileHidden([host], () => pending.promise)
  try {
    await expect(capture(host)).rejects.toMatchObject({ data: { reason: 'capture_in_progress' } })
    await expect(capture(windowContents())).resolves.toBe('png')
  } finally {
    pending.reject(failure)
    await expect(first).rejects.toBe(failure)
  }
  expect(host.getBackgroundThrottling()).toBe(true)
  await expect(capture(host)).resolves.toBe('png')
})
