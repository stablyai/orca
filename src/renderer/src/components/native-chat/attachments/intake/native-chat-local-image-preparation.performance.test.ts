// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { prepareNativeChatLocalImage } from './native-chat-local-image-preparation'
import { attachNativeChatLocalAttachmentPaths } from './native-chat-local-attachment-drop'

afterEach(() => vi.unstubAllGlobals())

it.each([100, 1000])('does not queue %i attachments behind stalled drafts', async (count) => {
  const read = Promise.withResolvers<ArrayBuffer>()
  const file = new File([new Uint8Array(4 * 1024 * 1024)], 'shot.png')
  const readFile = vi.spyOn(file, 'arrayBuffer').mockReturnValue(read.promise)
  const live = () => true
  const first = prepareNativeChatLocalImage('/stall-a.png', 'draft-a', live, file)
  try {
    await prepareNativeChatLocalImage('/sibling.png', 'draft-a', live, file)
    expect(readFile).toHaveBeenCalledTimes(1)
    const second = prepareNativeChatLocalImage('/stall-b.png', 'draft-b', live, file)
    try {
      await Promise.all(
        Array.from({ length: count }, (_, index) =>
          prepareNativeChatLocalImage(`/ready-${index}.png`, `draft-${index}`, live, file)
        )
      )
      expect(readFile).toHaveBeenCalledTimes(2)
    } finally {
      read.resolve(new ArrayBuffer(0))
      await second
    }
  } finally {
    read.resolve(new ArrayBuffer(0))
    await first
  }
  await prepareNativeChatLocalImage('/successor.png', 'draft-a', live, file)
  expect(readFile).toHaveBeenCalledTimes(3)
})

it.each([10, 100])('issues one metadata read at a time for a drop of %i files', async (count) => {
  const read = Promise.withResolvers<{ size: number; isDirectory: boolean }>()
  const stat = vi.fn(() => read.promise)
  const readFileChunk = vi.fn(async () => ({ contentBase64: '', bytesRead: 0, eof: true }))
  vi.stubGlobal('api', { fs: { stat, readFileChunk } })
  const reserved = Array.from({ length: count }, (_, index) => ({
    path: `/share/picture-${index}.png`,
    chipId: String(index)
  }))
  const attachResolvedPaths = vi.fn()
  const attaching = attachNativeChatLocalAttachmentPaths({
    reserved,
    owner: { kind: 'local', structuredSessionId: 'draft-id', preparesImages: true },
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
  expect(readFileChunk).not.toHaveBeenCalled()
  expect(attachResolvedPaths.mock.lastCall?.[0]).toEqual(reserved.map(({ path }) => path))
})
