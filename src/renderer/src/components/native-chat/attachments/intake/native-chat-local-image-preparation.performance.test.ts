// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { prepareNativeChatLocalImage } from './native-chat-local-image-preparation'
import { attachNativeChatLocalAttachmentPaths } from './native-chat-local-attachment-drop'
import { fitNativeChatAgentImage } from './native-chat-agent-image-fit'

vi.mock('./native-chat-agent-image-fit', () => ({ fitNativeChatAgentImage: vi.fn() }))

afterEach(() => vi.unstubAllGlobals())

function screenshotFile(name: string, width = 3456, height = 2234): File {
  const bytes = new Uint8Array(4 * 1024 * 1024)
  bytes.set([137, 80, 78, 71, 13, 10, 26, 10])
  bytes.set([0, 0, 0, 13, 73, 72, 68, 82], 8)
  new DataView(bytes.buffer).setUint32(16, width)
  new DataView(bytes.buffer).setUint32(20, height)
  bytes.set([73, 68, 65, 84], 37)
  return new File([bytes], name)
}

it('leaves an image over the renderer pixel budget on the original path', async () => {
  const file = screenshotFile('wide.png', 8000, 5000)
  const read = vi.spyOn(file, 'arrayBuffer')
  await prepareNativeChatLocalImage('/wide.png', 'draft-pixels', () => true, file)
  expect(read).not.toHaveBeenCalled()
})

it.each([100, 1000])('does not queue %i attachments behind stalled drafts', async (count) => {
  const read = Promise.withResolvers<ArrayBuffer>()
  const file = screenshotFile('shot.png')
  const readFile = vi.spyOn(file, 'arrayBuffer').mockReturnValue(read.promise)
  const live = () => true
  const first = prepareNativeChatLocalImage('/stall-a.png', 'draft-a', live, file)
  try {
    await vi.waitFor(() => expect(readFile).toHaveBeenCalledTimes(1))
    await prepareNativeChatLocalImage('/sibling.png', 'draft-a', live, file)
    expect(readFile).toHaveBeenCalledTimes(1)
    const second = prepareNativeChatLocalImage('/stall-b.png', 'draft-b', live, file)
    try {
      await vi.waitFor(() => expect(readFile).toHaveBeenCalledTimes(2))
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
    owner: {
      kind: 'local',
      structuredSessionId: 'draft-id',
      imagePreparationMaxBytes: 50 * 1024 * 1024
    },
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

it.each([10, 100])(
  'attaches %i trusted files and a later drop while one optional encode is held',
  async (count) => {
    const encoded = Promise.withResolvers<Blob>()
    const started = Promise.withResolvers<void>()
    vi.mocked(fitNativeChatAgentImage)
      .mockReset()
      .mockImplementation(() => {
        started.resolve()
        return encoded.promise
      })
    const digest = vi.fn()
    vi.stubGlobal('crypto', { subtle: { digest } })
    vi.stubGlobal('api', { fs: { stat: async () => ({ size: 4 * 1024 * 1024 }) } })
    const file = screenshotFile('retina.png')
    const overLimitPath = '/oversized.png'
    const overLimit = screenshotFile('oversized.png')
    Object.defineProperty(overLimit, 'size', { value: 21 * 1024 * 1024 })
    const readOverLimit = vi.spyOn(overLimit, 'arrayBuffer')
    const read = vi.spyOn(file, 'arrayBuffer')
    const attached = new Map<string, string>()
    const drop = (paths: string[]) =>
      attachNativeChatLocalAttachmentPaths({
        reserved: paths.map((path) => ({ path, chipId: path })),
        owner: {
          kind: 'local',
          structuredSessionId: 'draft-drop',
          imagePreparationMaxBytes: 20 * 1024 * 1024
        },
        chips: {
          begin: () => null,
          resolve: (id, path) => {
            attached.set(id, path)
            return true
          },
          drop: () => true,
          attachReferences: () => true
        },
        filesByPath: new Map(
          paths.map((path) => [path, path === overLimitPath ? overLimit : file])
        ),
        isAttachmentCurrent: (id, path) => attached.get(id) === path,
        claimedPaths: new Set(),
        isAbandoned: () => false,
        ownerStillCurrent: () => true,
        attachResolvedPaths: (_paths, _connection, options) => options?.operation?.apply(null),
        setNotice: () => {}
      })
    const paths = Array.from({ length: count }, (_, index) => `/shot-${index}.png`)
    try {
      await drop([overLimitPath, ...paths])
      expect([...attached.values()]).toEqual([overLimitPath, ...paths])
      await started.promise
      await drop(['/second-drop.png'])
      await vi.dynamicImportSettled()
      expect(attached.get('/second-drop.png')).toBe('/second-drop.png')
      attached.delete(paths[0]!)
    } finally {
      encoded.resolve(new Blob(['late fitted copy'], { type: 'image/png' }))
      await new Promise<void>((resolve) => setTimeout(resolve, 0))
    }
    expect(read).toHaveBeenCalledTimes(1)
    expect(readOverLimit).not.toHaveBeenCalled()
    expect(digest).not.toHaveBeenCalled()
  }
)
