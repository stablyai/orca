import { expect, it, vi } from 'vitest'
import { acquireNativeChatImageThumbnail } from './native-chat-image-thumbnail'

function pngHeader(width: number, height: number): Blob {
  const bytes = new Uint8Array(33)
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52])
  const view = new DataView(bytes.buffer)
  view.setUint32(16, width)
  view.setUint32(20, height)
  return new Blob([bytes], { type: 'image/png' })
}

async function blockedOnEachShowing(src: string): Promise<boolean[]> {
  const showings: boolean[] = []
  for (let i = 0; i < 2; i += 1) {
    const geometry = { targetWidth: 683, targetHeight: 384, crop: 'contain' as const }
    const handle = await acquireNativeChatImageThumbnail(src, geometry).promise
    showings.push(handle.blocked)
    handle.release()
  }
  return showings
}

it('forgets a failed read but refuses an unsafe picture every time', async () => {
  const read = vi.spyOn(globalThis, 'fetch')
  read.mockRejectedValueOnce(new TypeError('read failed'))
  read.mockImplementation(
    async (src) =>
      new Response(src === 'blob:good' ? pngHeader(800, 600) : pngHeader(60_000, 60_000))
  )
  expect(await blockedOnEachShowing('blob:good')).toEqual([true, false])
  expect(await blockedOnEachShowing('blob:unsafe')).toEqual([true, true])
  read.mockRestore()
})
