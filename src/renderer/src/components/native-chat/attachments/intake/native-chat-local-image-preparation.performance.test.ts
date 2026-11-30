// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { prepareNativeChatLocalImage } from './native-chat-local-image-preparation'
import { attachNativeChatLocalAttachmentPaths } from './native-chat-local-attachment-drop'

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

it.each([10, 100])('issues one metadata read at a time for a drop of %i files', async (count) => {
  const read = Promise.withResolvers<{ size: number; isDirectory: boolean }>()
  const stat = vi.fn(() => read.promise)
  vi.stubGlobal('api', { fs: { stat } })
  const reserved = Array.from({ length: count }, (_, index) => ({
    path: `/share/picture-${index}.png`,
    chipId: String(index)
  }))
  const attachResolvedPaths = vi.fn()
  const attaching = attachNativeChatLocalAttachmentPaths({
    reserved,
    owner: { kind: 'local' },
    chips: {
      begin: () => null,
      resolve: () => true,
      drop: () => true,
      attachReferences: () => true
    },
    claimedPaths: new Set(),
    isAbandoned: () => false,
    ownerStillCurrent: () => true,
    attachResolvedPaths,
    setNotice: () => {}
  })
  try {
    expect(stat).toHaveBeenCalledTimes(1)
  } finally {
    read.resolve({ size: 1, isDirectory: false })
    await attaching
  }
  expect(stat).toHaveBeenCalledTimes(count)
  expect(attachResolvedPaths.mock.lastCall?.[0]).toEqual(reserved.map(({ path }) => path))
})
