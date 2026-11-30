// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { prepareNativeChatLocalImage } from './native-chat-local-image-preparation'

afterEach(() => vi.unstubAllGlobals())

it.each([100, 1000])('does not queue %i attachments behind stalled drafts', async (count) => {
  const read = Promise.withResolvers<{ size: number; isDirectory: boolean }>()
  const stat = vi.fn(() => read.promise)
  vi.stubGlobal('api', { fs: { stat } })
  const live = () => true
  const first = prepareNativeChatLocalImage('/stall-a.png', 'draft-a', live)
  try {
    await prepareNativeChatLocalImage('/sibling.png', 'draft-a', live)
    expect(stat).toHaveBeenCalledTimes(1)
    const second = prepareNativeChatLocalImage('/stall-b.png', 'draft-b', live)
    try {
      await Promise.all(
        Array.from({ length: count }, (_, index) =>
          prepareNativeChatLocalImage(`/ready-${index}.png`, `draft-${index}`, live)
        )
      )
      expect(stat).toHaveBeenCalledTimes(2)
    } finally {
      read.resolve({ size: 0, isDirectory: false })
      await second
    }
  } finally {
    read.resolve({ size: 0, isDirectory: false })
    await first
  }
  await prepareNativeChatLocalImage('/successor.png', 'draft-a', live)
  expect(stat).toHaveBeenCalledTimes(3)
})
