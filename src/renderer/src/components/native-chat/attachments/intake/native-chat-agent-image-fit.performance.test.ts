// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { encodeCanvasImageBlob } from '@/lib/clipboard/images/image-blob-png'
import { fitNativeChatAgentImage } from './native-chat-agent-image-fit'

vi.mock('@/lib/clipboard/images/image-blob-png', () => ({ encodeCanvasImageBlob: vi.fn() }))
afterEach(() => vi.unstubAllGlobals())

it.each([10, 100])('starts no canvas work after submission during %i decodes', async (count) => {
  const source = new Uint8Array(41)
  source.set([137, 80, 78, 71, 13, 10, 26, 10])
  source.set([0, 0, 0, 13, 73, 72, 68, 82], 8)
  const view = new DataView(source.buffer)
  view.setUint32(16, 9000)
  view.setUint32(20, 1000)
  source.set([73, 68, 65, 84], 37)
  const encode = vi.mocked(encodeCanvasImageBlob)
  encode.mockClear()
  for (let index = 0; index < count; index++) {
    const decode = Promise.withResolvers<void>()
    const started = Promise.withResolvers<void>()
    vi.stubGlobal(
      'Image',
      class {
        naturalWidth = 9000
        naturalHeight = 1000
        decode() {
          started.resolve()
          return decode.promise
        }
      }
    )
    const active = new AbortController()
    const fitted = fitNativeChatAgentImage(source, () => active.signal.throwIfAborted())
    await expect(
      Promise.race([started.promise.then(() => 'decode'), fitted.then(() => 'settled')])
    ).resolves.toBe('decode')
    active.abort()
    decode.resolve()
    await expect(fitted).rejects.toBe(active.signal.reason)
  }
  expect(encode).not.toHaveBeenCalled()
})
