import { describe, expect, it } from 'vitest'
import { fetchWebStoreIconDataUrl } from './browser-extension-webstore-download'

const ICON_URL = 'https://lh3.googleusercontent.com/test-icon.png'

function raceWithHangGuard<T>(promise: Promise<T>, maxWaitMs = 150): Promise<T | 'HUNG'> {
  let timer: ReturnType<typeof setTimeout> | null = null
  return Promise.race([
    promise,
    new Promise<'HUNG'>((resolve) => {
      timer = setTimeout(() => resolve('HUNG'), maxWaitMs)
    })
  ]).finally(() => {
    if (timer !== null) {
      clearTimeout(timer)
    }
  })
}

describe('fetchWebStoreIconDataUrl', () => {
  it('aborts a stalled icon request once the stall timeout expires', async () => {
    const fetcher = (_url: string, init?: RequestInit): Promise<Response> =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener(
          'abort',
          () => reject(init.signal?.reason ?? new Error('aborted')),
          { once: true }
        )
      })

    await expect(
      raceWithHangGuard(fetchWebStoreIconDataUrl(ICON_URL, fetcher, 20))
    ).rejects.toThrow('Icon download timed out')
  })

  it('aborts a stalled icon response body stream once the stall timeout expires', async () => {
    const fetcher = async (_url: string, init?: RequestInit): Promise<Response> => {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array([0x89, 0x50, 0x4e, 0x47]))
          init?.signal?.addEventListener(
            'abort',
            () => controller.error(init.signal?.reason ?? new Error('aborted')),
            { once: true }
          )
        }
      })
      return new Response(body, { status: 200, headers: { 'content-type': 'image/png' } })
    }

    await expect(
      raceWithHangGuard(fetchWebStoreIconDataUrl(ICON_URL, fetcher, 20))
    ).rejects.toThrow('Icon download timed out')
  })

  it('returns the base64 data URL when chunks arrive before the stall timeout', async () => {
    const fetcher = async (): Promise<Response> => {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array([0x89, 0x50]))
          setTimeout(() => {
            controller.enqueue(new Uint8Array([0x4e, 0x47]))
            controller.close()
          }, 10)
        }
      })
      return new Response(body, { status: 200, headers: { 'content-type': 'image/png' } })
    }

    await expect(fetchWebStoreIconDataUrl(ICON_URL, fetcher, 80)).resolves.toBe(
      `data:image/png;base64,${Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString('base64')}`
    )
  })
})
