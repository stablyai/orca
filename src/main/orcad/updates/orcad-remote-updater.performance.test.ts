import { Writable } from 'node:stream'
import { describe, expect, it } from 'vitest'
import { streamAndHashDownload } from './orcad-release-stream'

describe('orcad remote updater performance contracts', () => {
  it.each([
    [10, 'c7c31ed6686bb62c7981c0ffc16759f7e60fb95231c847964d2674a4d269fe72'],
    [100, 'a093eff2b36284227d4395a9118aefaca30a3d6e0d0dc6b86fec72ad3b77acdf']
  ])('bounds listener count across %i backpressure drains', async (chunks, expectedDigest) => {
    let maxErrorListeners = 0
    let maxDrainListeners = 0
    const backpressured = new Writable({
      highWaterMark: 1,
      write(_chunk, _encoding, callback) {
        queueMicrotask(() => {
          maxErrorListeners = Math.max(maxErrorListeners, backpressured.listenerCount('error'))
          maxDrainListeners = Math.max(maxDrainListeners, backpressured.listenerCount('drain'))
          callback()
        })
      }
    })
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let i = 0; i < chunks; i += 1) {
          controller.enqueue(new Uint8Array([1, 2, 3, 4]))
        }
        controller.close()
      }
    })
    const digest = await streamAndHashDownload(new Response(body), 'unused', {
      fileStream: backpressured
    })
    expect(digest).toBe(expectedDigest)
    expect(maxErrorListeners).toBeLessThanOrEqual(2)
    expect(maxDrainListeners).toBe(1)
    expect(backpressured.listenerCount('error')).toBe(0)
    expect(backpressured.listenerCount('drain')).toBe(0)
  })
})
