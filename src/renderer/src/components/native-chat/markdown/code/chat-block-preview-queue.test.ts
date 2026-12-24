import { expect, it, vi } from 'vitest'
import { requestChatBlockPreview } from './chat-block-preview-queue'

it('keeps cancelled reads in the concurrency limit until they settle', async ({
  onTestFinished
}) => {
  const busy = Promise.withResolvers<void>()
  const finish = Promise.withResolvers<null>()
  const thirdStarted = Promise.withResolvers<void>()
  let started = 0
  let active = 0
  let peak = 0
  async function readChatBlock(): Promise<null> {
    peak = Math.max(peak, ++active)
    if (++started === 2) {
      busy.resolve()
    } else if (started === 3) {
      thirdStarted.resolve()
    }
    try {
      return await finish.promise
    } finally {
      active--
    }
  }
  vi.stubGlobal('window', { api: { plugins: { readChatBlock } } })
  onTestFinished(() => {
    vi.unstubAllGlobals()
  })
  const enqueue = () => requestChatBlockPreview('acme.time', 'timeline', 'sample', false, () => {})
  const cancelFirst = enqueue()
  const cancelSecond = enqueue()
  const cancelThird = enqueue()
  await busy.promise
  cancelFirst()
  cancelSecond()
  finish.resolve(null)
  await thirdStarted.promise
  cancelThird()
  expect(peak).toBe(2)
})
