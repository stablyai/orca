import { describe, expect, it } from 'vitest'
import { modelServicesReachable } from './bot-model-relay-network'

describe('modelServicesReachable', () => {
  it('counts any HTTP answer from one service as reachable', async () => {
    const reachable = await modelServicesReachable(async (url) => {
      if (url.includes('openai')) {
        return new Response(null, { status: 421 })
      }
      throw new Error('ENOTFOUND')
    })
    expect(reachable).toBe(true)
  })

  it('is unreachable when every service fails or hangs past the timeout', async () => {
    expect(
      await modelServicesReachable(async () => {
        throw new Error('ENOTFOUND')
      })
    ).toBe(false)
    expect(
      await modelServicesReachable(
        (_url, init) =>
          new Promise((_resolve, reject) =>
            init.signal?.addEventListener('abort', () => reject(new Error('aborted')))
          ),
        5
      )
    ).toBe(false)
  })
})
